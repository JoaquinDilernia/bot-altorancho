// Crea la plantilla de WhatsApp con el botón del formulario de cambios
// (returnsForm.js → envío manual desde el panel con la ventana de 24 h cerrada).
// La plantilla queda atada al flow: si cambia META_RETURNS_FLOW_ID, crear otra
// con otro nombre (PLANTILLA=...) y cargar RETURNS_FORM_TEMPLATE en Railway.
//
//   node --env-file=.env scripts/crear-plantilla-formulario-cambio.mjs
//   (FLOW_ID=... para otro flow, PLANTILLA=... para otro nombre)
const { META_ACCESS_TOKEN: token, META_WHATSAPP_BUSINESS_ACCOUNT_ID: wabaId } = process.env;
const flowId = process.env.FLOW_ID || process.env.META_RETURNS_FLOW_ID;
const name = process.env.PLANTILLA || 'formulario_cambio';
if (!token || !wabaId || !flowId) { console.error('Faltan META_ACCESS_TOKEN / META_WHATSAPP_BUSINESS_ACCOUNT_ID / FLOW_ID'); process.exit(1); }

const body = {
  name,
  language: 'es_AR',
  category: 'UTILITY',
  components: [
    {
      type: 'BODY',
      text: 'Hola {{1}}, te enviamos el formulario para gestionar el cambio o la devolución de tu pedido #{{2}} de Altorancho. Tocá el botón para completarlo.',
      example: { body_text: [['Ana', '65999']] },
    },
    {
      type: 'BUTTONS',
      buttons: [{ type: 'FLOW', text: 'Completar solicitud', flow_id: flowId, navigate_screen: 'CAMBIO', flow_action: 'navigate' }],
    },
  ],
};

const res = await fetch(`https://graph.facebook.com/v21.0/${wabaId}/message_templates`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const data = await res.json();
if (!res.ok) { console.error('Error:', JSON.stringify(data.error ?? data)); process.exit(1); }
console.log('Plantilla creada:', JSON.stringify(data));
