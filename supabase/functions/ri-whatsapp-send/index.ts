// Server-side WhatsApp boundary. No SMS. Provider activation is intentionally deferred.
// This function does not read provider secrets and never reports successful delivery.
// A reviewed provider adapter must be added separately after consent/template approval.
Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ success: false, status: "not_configured", sent: false }), {
      status: 405,
      headers: { "content-type": "application/json" },
    });
  }

  let body: { outbox_id?: string; message_key?: string } = {};
  try {
    body = await req.json();
  } catch {
    // An invalid request is not a provider attempt and must not be retried with a new key.
  }

  return new Response(
    JSON.stringify({
      success: false,
      status: "not_configured",
      sent: false,
      delivered: false,
      no_sms_fallback: true,
      provider_activation: false,
      outbox_id: body.outbox_id ?? null,
      message_key: body.message_key ?? null,
      recovery: "Keep the durable original key; review consent, provider configuration, template approval, and delivery status. Do not resend with a new key.",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
});
