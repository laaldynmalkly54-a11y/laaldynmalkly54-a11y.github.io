import { createClient } from "npm:@supabase/supabase-js@2";
import * as webpush from "jsr:@negrel/webpush";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://laaldynmalkly54-a11y.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function b64urlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
function bytesToB64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}
function convertVapidKeys(publicKey: string, privateKey: string) {
  const pub = b64urlToBytes(publicKey);
  const priv = b64urlToBytes(privateKey);
  if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) {
    throw new Error("VAPID key format is invalid. Expected P-256 public (65 bytes) and private (32 bytes).");
  }
  return {
    publicKey: {
      kty: "EC", crv: "P-256", alg: "ES256",
      x: bytesToB64url(pub.slice(1, 33)),
      y: bytesToB64url(pub.slice(33, 65)),
      key_ops: ["verify"], ext: true,
    },
    privateKey: {
      kty: "EC", crv: "P-256", alg: "ES256",
      x: bytesToB64url(pub.slice(1, 33)),
      y: bytesToB64url(pub.slice(33, 65)),
      d: bytesToB64url(priv),
      key_ops: ["sign"], ext: true,
    },
  };
}

let serverPromise: Promise<webpush.ApplicationServer> | null = null;
async function getPushServer() {
  if (!serverPromise) {
    serverPromise = (async () => {
      const pub = Deno.env.get("VAPID_PUBLIC_KEY");
      const priv = Deno.env.get("VAPID_PRIVATE_KEY");
      if (!pub || !priv) throw new Error("VAPID secrets are missing.");
      const keys = await webpush.importVapidKeys(convertVapidKeys(pub, priv), { extractable: false });
      return await webpush.ApplicationServer.new({
        contactInformation: Deno.env.get("VAPID_SUBJECT") || "mailto:admin@world-woman-store.example",
        vapidKeys: keys,
      });
    })();
  }
  return await serverPromise;
}

const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
const queenPushSecret = secretKeys["queen_push"];
if (!queenPushSecret) {
  throw new Error("Missing queen_push secret API key in Supabase Edge Function environment.");
}

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  queenPushSecret,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

async function sendToSubscription(row: { id: string; subscription: any }, payload: object) {
  const stored = row.subscription || {};
  const pushSub = stored.pushSubscription || stored;
  const endpoint = pushSub.endpoint;
  if (!endpoint || !pushSub.keys?.p256dh || !pushSub.keys?.auth) return false;
  try {
    const app = await getPushServer();
    const subscriber = app.subscribe({
      endpoint,
      keys: { p256dh: pushSub.keys.p256dh, auth: pushSub.keys.auth },
    });
    await subscriber.pushTextMessage(JSON.stringify(payload), {});
    return true;
  } catch (error) {
    const message = String(error);
    console.error("Web push failed:", message);
    if (/410|404|gone|expired/i.test(message)) {
      await supabase.from("queen_push_subscriptions").delete().eq("id", row.id);
    }
    return false;
  }
}

async function scanProducts() {
  const { data: products, error } = await supabase
    .from("products")
    .select("id,name,price,sale_price,quantity,active")
    .eq("active", true);
  if (error) throw error;

  const { data: states, error: stateError } = await supabase
    .from("queen_product_state")
    .select("product_id,product_name,quantity");
  if (stateError) throw stateError;

  const previous = new Map((states || []).map((s: any) => [s.product_id, s]));
  if (!states || states.length === 0) {
    const baseline = (products || []).map((p: any) => ({
      product_id: p.id, product_name: p.name,
      quantity: Number(p.quantity || 0), active: true,
      updated_at: new Date().toISOString(),
    }));
    if (baseline.length) {
      const { error: insertError } = await supabase.from("queen_product_state").upsert(baseline);
      if (insertError) throw insertError;
    }
    return { initialized: true, checked: baseline.length, sent: 0 };
  }

  const { data: subscribers, error: subError } = await supabase
    .from("queen_push_subscriptions").select("id,subscription");
  if (subError) throw subError;

  let sent = 0;
  const updates = [];
  for (const p of (products || []) as any[]) {
    const old: any = previous.get(p.id);
    const qty = Number(p.quantity || 0);
    if (!old) {
      const payload = {
        title: "وصل منتج جديد 🆕👑",
        body: p.name + " وصل حديثاً إلى عالم المرأة",
        url: "https://laaldynmalkly54-a11y.github.io/world-woman-store-preview/queen-radar.html",
        tag: "queen-new-" + p.id,
      };
      for (const sub of (subscribers || []) as any[]) {
        if (await sendToSubscription(sub, payload)) sent++;
      }
    } else if (Number(old.quantity || 0) <= 0 && qty > 0) {
      const payload = {
        title: "رجع للمخزون 👑",
        body: p.name + " متوفر الآن في عالم المرأة",
        url: "https://laaldynmalkly54-a11y.github.io/world-woman-store-preview/queen-radar.html",
        tag: "queen-restock-" + p.id,
      };
      for (const sub of (subscribers || []) as any[]) {
        const saved = (sub as any).subscription || {};
        const watch = Array.isArray(saved.watchlist) ? saved.watchlist : [];
        if (watch.includes(p.id) && await sendToSubscription(sub, payload)) sent++;
      }
    }
    updates.push({
      product_id: p.id, product_name: p.name,
      quantity: qty, active: true, updated_at: new Date().toISOString(),
    });
  }
  if (updates.length) {
    const { error: updateError } = await supabase.from("queen_product_state").upsert(updates);
    if (updateError) throw updateError;
  }
  return { initialized: false, checked: updates.length, sent };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405, headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));
    const action = body?.action;

    if (action === "subscribe") {
      const origin = req.headers.get("origin");
      if (origin !== "https://laaldynmalkly54-a11y.github.io") {
        return Response.json({ error: "Origin not allowed" }, { status: 403, headers: corsHeaders });
      }
      const sub = body?.subscription;
      const endpoint = typeof sub?.endpoint === "string" ? sub.endpoint : "";
      let endpointUrl: URL | null = null;
      try { endpointUrl = new URL(endpoint); } catch (_) { endpointUrl = null; }
      const host = endpointUrl?.hostname.toLowerCase() || "";
      // Accept known browser push services only; do not let public callers make
      // the function send Web Push requests to arbitrary HTTPS hosts.
      const allowedPushHost =
        host === "fcm.googleapis.com" ||
        host === "updates.push.services.mozilla.com" ||
        host === "web.push.apple.com" ||
        host.endsWith(".notify.windows.com");
      const p256dh = sub?.keys?.p256dh;
      const auth = sub?.keys?.auth;
      const validKey = (value: unknown, min: number, max: number) =>
        typeof value === "string" && value.length >= min && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
      if (
        !endpointUrl || endpointUrl.protocol !== "https:" || !allowedPushHost ||
        endpoint.length > 2048 ||
        !validKey(p256dh, 80, 100) || !validKey(auth, 16, 32)
      ) {
        return Response.json({ error: "Invalid push subscription" }, { status: 400, headers: corsHeaders });
      }
      const watchlist = Array.isArray(body.watchlist)
        ? [...new Set(body.watchlist.filter((x: unknown) => typeof x === "string" && x.length <= 128))].slice(0, 200)
        : [];
      const record = { endpoint, subscription: { pushSubscription: sub, watchlist } };
      const { error } = await supabase.from("queen_push_subscriptions").upsert(record, { onConflict: "endpoint" });
      if (error) throw error;
      const { data: saved, error: readError } = await supabase.from("queen_push_subscriptions")
        .select("id,subscription").eq("endpoint", endpoint).single();
      if (readError) throw readError;
      await sendToSubscription(saved, {
        title: "رادار الملكة جاهز 👑",
        body: "تم تفعيل التنبيهات الخلفية بنجاح.",
        url: "https://laaldynmalkly54-a11y.github.io/world-woman-store-preview/queen-radar.html",
        tag: "queen-push-ready",
      });
      return Response.json({ ok: true }, { headers: corsHeaders });
    }

    if (action === "scan") {
      const expected = queenPushSecret;
      const supplied = req.headers.get("apikey");
      if (!expected || !supplied || supplied !== expected) {
        return Response.json({ error: "Unauthorized" }, { status: 401, headers: corsHeaders });
      }
      const result = await scanProducts();
      return Response.json({ ok: true, ...result }, { headers: corsHeaders });
    }

    return Response.json({ error: "Unknown action" }, { status: 400, headers: corsHeaders });
  } catch (error) {
    console.error("queen-push error:", error);
    return Response.json({ error: String(error) }, { status: 500, headers: corsHeaders });
  }
});
