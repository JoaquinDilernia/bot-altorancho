import { useEffect, useState } from 'react';
import { authFetch, BASE_URL } from '../lib/api';
import { normalizeHex, DEFAULT_BRAND } from '../lib/brand';
import { useBrand } from '../contexts/BrandContext';
import styles from './Config.module.css';

const DAYS_ES = {
  monday: 'Lunes', tuesday: 'Martes', wednesday: 'Miércoles',
  thursday: 'Jueves', friday: 'Viernes', saturday: 'Sábado', sunday: 'Domingo',
};

function toNum(v) { return v === '' ? null : Number(v); }

export default function Config() {
  const { updateBrand } = useBrand();
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => { fetchConfig(); }, []);

  async function fetchConfig() {
    try {
      const res = await authFetch(BASE_URL + '/api/config');
      const data = await res.json();
      setConfig(data.config);
    } finally {
      setLoading(false);
    }
  }

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    setSaveError('');
    try {
      const brandColor = normalizeHex(config.brandColor);
      const body = { ...config, brandColor };
      const res = await authFetch(BASE_URL + '/api/config', {
        method: 'PUT',
        body,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }
      setConfig(body);
      updateBrand({ brandColor, botName: body.botName });
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      setSaved(false);
      setSaveError(`No se pudo guardar: ${err.message}`);
    } finally {
      setSaving(false);
    }
  }

  function setScheduleDay(day, field, value) {
    setConfig((prev) => ({
      ...prev,
      businessHours: {
        ...prev.businessHours,
        schedule: {
          ...prev.businessHours.schedule,
          [day]: { ...prev.businessHours.schedule[day], [field]: value },
        },
      },
    }));
  }

  if (loading || !config) return <div className={styles.loading}>Cargando...</div>;

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Configuración</h1>
          <p className={styles.subtitle}>Personalizá el comportamiento de Alto</p>
        </div>
      </header>

      <form onSubmit={handleSave} className={styles.form}>
        {/* Mensajes */}
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Mensajes del bot</h2>
          <div className={styles.fields}>
            <div className={styles.field}>
              <label className={styles.label}>Nombre del bot</label>
              <input
                className={styles.input}
                value={config.botName}
                onChange={(e) => setConfig({ ...config, botName: e.target.value })}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label} htmlFor="brandColorText">Color de marca</label>
              <div className={styles.colorRow}>
                <input
                  type="color"
                  className={styles.colorSwatch}
                  aria-label="Elegir color de marca"
                  value={normalizeHex(config.brandColor)}
                  onChange={(e) => setConfig({ ...config, brandColor: e.target.value })}
                />
                <input
                  id="brandColorText"
                  className={styles.input}
                  style={{ maxWidth: 120 }}
                  value={config.brandColor ?? DEFAULT_BRAND}
                  maxLength={7}
                  onChange={(e) => setConfig({ ...config, brandColor: e.target.value })}
                  onBlur={(e) => setConfig({ ...config, brandColor: normalizeHex(e.target.value) })}
                />
              </div>
              <p className={styles.hint}>Se usa en el logo, los botones y el rostro del bot. Si el valor no es válido se usa el carbón por defecto ({DEFAULT_BRAND}).</p>
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Personalidad del bot</label>
              <textarea
                className={styles.textarea}
                value={config.botPersonality ?? ''}
                onChange={(e) => setConfig({ ...config, botPersonality: e.target.value })}
                rows={6}
                placeholder="Describí cómo debe comportarse el bot: tono, estilo, qué puede y no puede decir..."
              />
              <p className={styles.hint}>Define el tono, estilo y límites del bot. Este texto se envía directamente al modelo de IA.</p>
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Mensaje de bienvenida</label>
              <textarea
                className={styles.textarea}
                value={config.welcomeMessage}
                onChange={(e) => setConfig({ ...config, welcomeMessage: e.target.value })}
                rows={3}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Mensaje fuera de horario</label>
              <textarea
                className={styles.textarea}
                value={config.offHoursMessage}
                onChange={(e) => setConfig({ ...config, offHoursMessage: e.target.value })}
                rows={3}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Tags de contacto — guía para el bot</label>
              <textarea
                className={styles.textarea}
                value={config.customerTagsGuide ?? ''}
                onChange={(e) => setConfig({ ...config, customerTagsGuide: e.target.value })}
                rows={6}
                placeholder={'Ej:\nMayorista → pide cantidades, factura A, revende.\nIluminación → consulta por lámparas, spots, artefactos.\nNordelta / Belgrano / San Isidro → según la sucursal que le queda.\nRecurrente → ya compró antes.'}
              />
              <p className={styles.hint}>El bot le pone tags al contacto (no a la conversación) cuando detecta una señal clara — se usan para segmentar difusiones. Esta guía se suma a los tags que ya existen. Si nada aplica y la señal es clara, el bot crea un tag nuevo.</p>
            </div>
          </div>
        </section>

        {/* Canales */}
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Canales activos</h2>
          <div className={styles.toggleRow}>
            <ToggleField
              label="WhatsApp"
              badge="whatsapp"
              checked={config.channels.whatsapp}
              onChange={(v) => setConfig({ ...config, channels: { ...config.channels, whatsapp: v } })}
            />
            <ToggleField
              label="Instagram"
              badge="instagram"
              checked={config.channels.instagram}
              onChange={(v) => setConfig({ ...config, channels: { ...config.channels, instagram: v } })}
            />
          </div>
        </section>

        {/* Alta demanda */}
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>Aviso de alta demanda</h2>
            <ToggleField
              label="Avisar demoras al derivar"
              checked={config.highDemandNotice === true}
              onChange={(v) => setConfig({ ...config, highDemandNotice: v })}
            />
          </div>
          <div className={styles.field}>
            <textarea
              className={styles.textarea}
              value={config.highDemandMessage ?? ''}
              onChange={(e) => setConfig({ ...config, highDemandMessage: e.target.value })}
              rows={3}
              placeholder="⚠️ Estamos con mucha demanda de consultas, así que los tiempos de respuesta pueden demorarse más de lo habitual. Te vamos a responder lo antes posible, en el orden en que llegaron los mensajes. ¡Gracias por tu paciencia!"
            />
            <p className={styles.hint}>
              Con el interruptor prendido, cada vez que el bot deriva a un área le avisa al cliente que hay demoras (en lugar de "un agente va a atenderte en breve").
              Si dejás el texto vacío se usa el de ejemplo. Apagalo cuando se normalice la demanda.
            </p>
          </div>
        </section>

        {/* Bandejas */}
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>Bandejas</h2>
            <ToggleField
              label="Preguntar si ya compró al empezar"
              checked={config.purchaseGate !== false}
              onChange={(v) => setConfig({ ...config, purchaseGate: v })}
            />
          </div>
          <p className={styles.hint}>
            Al arrancar una charla por WhatsApp el bot pregunta "¿ya hiciste una compra?" y, si dice que sí, "¿ya recibiste tu pedido?".
            Con eso, si se deriva, el chat cae directo en Preventa o en Postventa (No recibió / Recibió).
          </p>
          <div className={styles.field}>
            <label className={styles.label}>Horas de espera para pasar a Crítico</label>
            <input
              className={styles.input}
              type="number"
              min="0.5"
              step="0.5"
              value={config.criticalWaitHours ?? 2}
              onChange={(e) => setConfig({ ...config, criticalWaitHours: e.target.value === '' ? null : Number(e.target.value) })}
            />
            <p className={styles.hint}>
              Un chat derivado pasa a Crítico cuando espera respuesta del equipo más de estas horas, contando solo el horario de atención.
              También pasa si el cliente manda 4 mensajes seguidos sin respuesta, o si el bot detecta un cliente muy enojado o un reclamo grave.
            </p>
          </div>
        </section>

        {/* SimpliRoute */}
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>SimpliRoute</h2>
            <ToggleField
              label="Botón de seguimiento en los avisos"
              checked={config.simpliRouteTrackingButton === true}
              onChange={(v) => setConfig({ ...config, simpliRouteTrackingButton: v })}
            />
          </div>
          <p className={styles.hint}>
            Agrega un botón "Ver seguimiento" a los 3 avisos automáticos de SimpliRoute (en camino / entregado / no entregado)
            que abre el link de tracking del pedido. <strong>Prendelo recién cuando las 3 plantillas en Meta tengan el botón URL aprobado</strong>{' '}
            (<code>https://livetracking.simpliroute.com/widget/account/100457/tracking/{'{{1}}'}</code>), si no Meta rechaza el envío.
          </p>
        </section>

        {/* Tarifas WhatsApp */}
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Tarifas WhatsApp (calculadora de difusiones)</h2>
          <p className={styles.hint}>
            Precio que cobra Meta por cada plantilla entregada en Argentina. Sacalo de la tabla oficial de precios de
            WhatsApp Business y actualizalo cuando Meta lo cambie.
          </p>
          {[
            ['marketing', 'USD por mensaje — Marketing', '0.0001'],
            ['utility', 'USD por mensaje — Utilidad', '0.0001'],
            ['arsRate', 'Cotización (ARS por 1 USD, opcional)', '1'],
          ].map(([key, label, step]) => (
            <div key={key} className={styles.field}>
              <label className={styles.label}>{label}</label>
              <input
                className={styles.input}
                type="number"
                min="0"
                step={step}
                value={config.pricing?.[key] ?? ''}
                onChange={(e) => setConfig({ ...config, pricing: { ...config.pricing, [key]: toNum(e.target.value) } })}
              />
            </div>
          ))}
        </section>

        {/* Flujo de conversación */}
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>Flujo de conversación</h2>
            <ToggleField
              label="Menú guiado (beta)"
              checked={config.flowMode === 'menu'}
              onChange={(v) => setConfig({ ...config, flowMode: v ? 'menu' : 'freeform' })}
            />
          </div>
          <p className={styles.hint}>
            Si está activo, la primera vez que un cliente escribe por WhatsApp ve un menú con botones
            (Estado de pedido / Cambios y devoluciones / Stock / Hablar con alguien) antes de pasar al chat libre con IA.
            Si el cliente ignora el menú y escribe directamente, el bot sigue funcionando como siempre.
          </p>
        </section>

        {/* Horarios */}
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>Horarios de atención</h2>
            <ToggleField
              label="Activar horarios"
              checked={config.businessHours.enabled}
              onChange={(v) => setConfig({ ...config, businessHours: { ...config.businessHours, enabled: v } })}
            />
          </div>

          {config.businessHours.enabled && (
            <div className={styles.schedule}>
              {Object.entries(config.businessHours.schedule).map(([day, val]) => (
                <div key={day} className={styles.scheduleRow}>
                  <div className={styles.scheduleDay}>
                    <input
                      type="checkbox"
                      id={day}
                      checked={val.active}
                      onChange={(e) => setScheduleDay(day, 'active', e.target.checked)}
                      className={styles.checkbox}
                    />
                    <label htmlFor={day} className={styles.scheduleDayLabel}>
                      {DAYS_ES[day]}
                    </label>
                  </div>
                  {val.active ? (
                    <div className={styles.scheduleTimes}>
                      <input
                        type="time"
                        className={styles.timeInput}
                        value={val.open ?? '09:00'}
                        onChange={(e) => setScheduleDay(day, 'open', e.target.value)}
                      />
                      <span className={styles.timeSep}>–</span>
                      <input
                        type="time"
                        className={styles.timeInput}
                        value={val.close ?? '18:00'}
                        onChange={(e) => setScheduleDay(day, 'close', e.target.value)}
                      />
                    </div>
                  ) : (
                    <span className={styles.scheduleOff}>Cerrado</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <div className={styles.formFooter}>
          {saved && <span className={styles.savedMsg}>✓ Cambios guardados</span>}
          {saveError && <span className={styles.saveError} role="alert">{saveError}</span>}
          <button type="submit" className={styles.btnPrimary} disabled={saving}>
            {saving ? 'Guardando...' : 'Guardar configuración'}
          </button>
        </div>
      </form>
    </div>
  );
}

function ToggleField({ label, checked, onChange, badge }) {
  return (
    <label className={styles.toggle}>
      <div
        className={`${styles.toggleSwitch} ${checked ? styles.toggleSwitchOn : ''}`}
        onClick={() => onChange(!checked)}
        role="checkbox"
        aria-checked={checked}
        tabIndex={0}
        onKeyDown={(e) => e.key === 'Enter' && onChange(!checked)}
      >
        <div className={styles.toggleThumb} />
      </div>
      <span className={styles.toggleLabel}>{label}</span>
    </label>
  );
}
