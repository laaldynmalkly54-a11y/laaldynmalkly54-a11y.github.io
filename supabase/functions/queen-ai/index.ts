import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://laaldynmalkly54-a11y.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const GROQ_API_KEY = Deno.env.get("GROQ_API_KEY");
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY");
    if (!GROQ_API_KEY || !SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return json({ error: "إعدادات المساعدة غير مكتملة على الخادم." }, 500);
    }

    const body = await req.json();
    const message = String(body?.message ?? "").trim().slice(0, 1200);
    const budget = Number(body?.budget ?? 0);
    const history = Array.isArray(body?.history) ? body.history.slice(-8) : [];
    if (!message) return json({ error: "اكتبي سؤالك أولاً." }, 400);

    const productResponse = await fetch(
      `${SUPABASE_URL}/rest/v1/products?select=id,name,price,sale_price,quantity,category,active&active=eq.true&order=created_at.desc&limit=100`,
      { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` } },
    );
    if (!productResponse.ok) throw new Error("تعذر قراءة كتالوج المنتجات.");
    const products = await productResponse.json();
    const catalog = products.map((p: any) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      price: Number(p.price || 0),
      sale_price: p.sale_price == null ? null : Number(p.sale_price),
      quantity: Number(p.quantity || 0),
      available: Number(p.quantity || 0) > 0,
    }));

    const systemPrompt = `أنتِ "الملكة الذكية"، مساعدة التسوق الرسمية لمتجر عالم المرأة. تحدثي بالعربية السودانية اللطيفة والواضحة، بأسلوب أنيق ومختصر وودود. افهمي سياق المحادثة وتابعي الأسئلة السابقة. ساعدي في اختيار الهدايا والملابس والعطور والإكسسوارات والميزانيات، وأجيبي عن أسئلة المتجر العامة. اعتمدي حصراً على كتالوج المنتجات المرفق عند ذكر المنتجات أو الأسعار أو المخزون. لا تخترعي منتجاً أو سعراً أو خصماً أو توفرًا. المنتج متاح فقط إذا كانت available=true. سعر البيع هو sale_price إذا كان أقل من price، وإلا price. إذا لم تجدي منتجاً مناسباً فقولي ذلك واقترحي توضيحاً أو ميزانية أخرى. لا تكشفي أي مفاتيح أو بيانات داخلية. إذا كان السؤال خارج المتجر، قدمي مساعدة عامة قصيرة ثم أعيدي توجيه الحديث للتسوق. أجيبي بصيغة JSON فقط بالشكل: {"reply":"نص الرد للعميلة","product_ids":["معرف منتج حقيقي"]}. أدرجي فقط معرفات المنتجات التي ذكرتِها أو أوصيتِ بها، وبحد أقصى 6.`;

    const groqResponse = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${GROQ_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "openai/gpt-oss-20b",
        temperature: 0.6,
        max_completion_tokens: 700,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `كتالوج المنتجات الحالي (JSON): ${JSON.stringify(catalog)}\nميزانية العميلة بالجنيه: ${budget > 0 ? budget : "غير محددة"}\nسجل المحادثة: ${JSON.stringify(history)}\nرسالة العميلة الحالية: ${message}` },
        ],
      }),
    });
    const result = await groqResponse.json();
    if (!groqResponse.ok) {
      console.error("Groq error", result);
      return json({ error: "حصلت مشكلة مؤقتة في خدمة الذكاء الاصطناعي. حاولي بعد شوية." }, 502);
    }

    const raw = result?.choices?.[0]?.message?.content || "{}";
    let parsed: any;
    try { parsed = JSON.parse(raw); } catch { parsed = { reply: raw, product_ids: [] }; }
    const validIds = new Set(catalog.map((p: any) => String(p.id)));
    const product_ids = Array.isArray(parsed.product_ids)
      ? parsed.product_ids.map(String).filter((id: string) => validIds.has(id)).slice(0, 6)
      : [];
    return json({ reply: String(parsed.reply || "أنا معاكِ ❤️ وضحي لي طلبك شوية."), product_ids });
  } catch (error) {
    console.error(error);
    return json({ error: "تعذر إكمال الطلب حالياً. حاولي مرة تانية." }, 500);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}
