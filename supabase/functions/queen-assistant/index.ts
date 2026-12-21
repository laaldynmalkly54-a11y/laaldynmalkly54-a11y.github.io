import { createClient } from "npm:@supabase/supabase-js@2";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://laaldynmalkly54-a11y.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    const origin = req.headers.get("origin");
    if (origin && origin !== "https://laaldynmalkly54-a11y.github.io") {
      return json({ error: "origin_not_allowed" }, 403);
    }

    const groqKey = Deno.env.get("GROQ_API_KEY");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
    if (!groqKey || !supabaseUrl || !supabaseKey) {
      console.error("Missing required server environment configuration");
      return json({ error: "server_configuration_incomplete" }, 500);
    }

    // Bound request size before parsing to reduce abuse and oversized prompts.
    const rawBody = await req.text();
    if (new TextEncoder().encode(rawBody).byteLength > 16000) {
      return json({ error: "request_too_large" }, 413);
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return json({ error: "invalid_request_body" }, 400);
      }
    } catch {
      return json({ error: "invalid_json" }, 400);
    }

    const question = typeof body.question === "string" ? body.question.trim().slice(0, 1000) : "";
    const rawBudget = Number(body.budget ?? 0);
    const budget = Number.isFinite(rawBudget) ? Math.min(100000000, Math.max(0, rawBudget)) : 0;
    // Only retain short, plain-text user/assistant turns. Never forward arbitrary objects.
    const history = Array.isArray(body.history)
      ? body.history.slice(-8).flatMap((item: unknown) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return [];
          const turn = item as Record<string, unknown>;
          if (turn.role !== "user" && turn.role !== "assistant") return [];
          if (typeof turn.content !== "string") return [];
          return [{ role: turn.role, content: turn.content.slice(0, 600) }];
        })
      : [];

    if (!question) return json({ error: "question_required_max_1000_chars" }, 400);

    // Enforce a database-backed per-client quota so repeated calls cannot
    // continuously spend the store's Groq allowance.
    const clientIp =
      req.headers.get("cf-connecting-ip") ??
      req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ??
      "unknown";
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${groqKey}:${clientIp}`),
    );
    const clientHash = Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    const rateLimitClient = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: allowed, error: rateLimitError } = await rateLimitClient.rpc(
      "queen_ai_allow_request",
      { p_client_hash: clientHash },
    );
    if (rateLimitError) {
      console.error("Queen AI rate limit check failed", rateLimitError.message);
      return json({ error: "service_temporarily_unavailable" }, 503);
    }
    if (allowed !== true) {
      return json({ error: "rate_limit_exceeded", message: "وصلتي الحد المؤقت للأسئلة. جربي بعد 10 دقائق." }, 429);
    }

    const productsResponse = await fetch(
      `${supabaseUrl}/rest/v1/products?select=id,name,price,sale_price,quantity,category,active&active=eq.true&order=created_at.desc&limit=100`,
      { headers: { apikey: supabaseKey, Authorization: `Bearer ${supabaseKey}` } },
    );
    if (!productsResponse.ok) {
      console.error("Products query failed", productsResponse.status, await productsResponse.text());
      return json({ error: "catalog_unavailable" }, 502);
    }

    const products = await productsResponse.json();
    const catalog = products.map((p: Record<string, unknown>) => ({
      id: String(p.id),
      name: String(p.name ?? ""),
      category: String(p.category ?? ""),
      price: Number(p.price ?? 0),
      sale_price: p.sale_price == null ? null : Number(p.sale_price),
      quantity: Number(p.quantity ?? 0),
      available: Number(p.quantity ?? 0) > 0,
    }));

    const systemPrompt = `أنتِ "الملكة الذكية"، مساعدة التسوق الرسمية لمتجر عالم المرأة. تحدثي بالعربية السودانية اللطيفة والواضحة وباختصار. افهمي سياق المحادثة. ساعدي في اختيار الهدايا والملابس والعطور والإكسسوارات والميزانيات، وأجيبي عن أسئلة المتجر العامة. عند ذكر المنتجات أو الأسعار أو المخزون اعتمدي حصراً على كتالوج المنتجات المرفق. لا تخترعي منتجاً أو سعراً أو خصماً أو توفرًا. المنتج متاح فقط إذا كانت available=true. سعر البيع هو sale_price إذا كان موجوداً وأقل من price، وإلا price. إذا لم تجدي منتجاً مناسباً فقولي ذلك بوضوح. لا تكشفي أي مفاتيح أو بيانات داخلية. أجيبي بصيغة JSON فقط: {"reply":"نص الرد","product_ids":["معرف منتج حقيقي"]}. أدرجي فقط معرفات المنتجات التي ذكرتِها أو أوصيتِ بها، وبحد أقصى 6.`;

    const groqResponse = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${groqKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "openai/gpt-oss-20b",
        temperature: 0.5,
        max_completion_tokens: 700,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `كتالوج المنتجات الحالي (JSON): ${JSON.stringify(catalog)}\nميزانية العميلة بالجنيه: ${budget > 0 ? budget : "غير محددة"}\nسجل المحادثة: ${JSON.stringify(history)}\nرسالة العميلة الحالية: ${question}` },
        ],
      }),
    });

    const result = await groqResponse.json();
    if (!groqResponse.ok) {
      console.error("Groq request failed", groqResponse.status, result);
      return json({ error: "ai_service_unavailable" }, 502);
    }

    const raw = result?.choices?.[0]?.message?.content ?? "{}";
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { reply: String(raw), product_ids: [] };
    }

    const validIds = new Set(catalog.map((p: { id: string }) => p.id));
    const product_ids = Array.isArray(parsed.product_ids)
      ? parsed.product_ids.map(String).filter((id: string) => validIds.has(id)).slice(0, 6)
      : [];

    return json({
      reply: String(parsed.reply ?? "أنا معاكِ ❤️ وضحي لي طلبك شوية."),
      product_ids,
    });
  } catch (error) {
    console.error("Queen assistant failure", error);
    return json({ error: "request_failed" }, 500);
  }
});
