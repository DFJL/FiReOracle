export const metadata = {
  title: 'Política de privacidad — FiReOracle',
}

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-[#080c08] text-zinc-300 px-6 py-12">
      <div className="max-w-2xl mx-auto space-y-6">
        <div>
          <p className="text-[9px] font-black text-[#a3e635]/50 uppercase tracking-[0.18em]">FiReOracle</p>
          <h1 className="text-2xl font-black text-white mt-1">Política de privacidad</h1>
          <p className="text-xs text-zinc-600 mt-1">Última actualización: diciembre 2026</p>
        </div>

        <p className="text-sm leading-relaxed">
          FiReOracle es una aplicación personal de finanzas, usada únicamente por su propio
          desarrollador para llevar el control de sus finanzas. No es un producto comercial ni
          está abierto al público: no recolecta, vende, ni comparte datos de terceros.
        </p>

        <section className="space-y-2">
          <h2 className="text-sm font-black text-white">Qué datos se usan</h2>
          <p className="text-sm leading-relaxed">
            La app se conecta de forma opcional a la cuenta de Gmail del propio usuario,
            únicamente con permiso de <span className="text-zinc-400 font-semibold">lectura</span> (<code className="text-[11px] bg-white/[0.06] px-1 rounded">gmail.readonly</code>),
            para leer notificaciones bancarias (avisos de transacción, comprobantes de pago) y
            extraer de ahí montos, fechas y comercios. Esta información se usa exclusivamente
            para alimentar el registro financiero personal del propio usuario dentro de la app.
          </p>
          <p className="text-sm leading-relaxed">
            No se leen correos ajenos a notificaciones bancarias, no se reenvía ni se comparte
            el contenido de ningún correo con terceros, y no se usa esta información con fines
            de publicidad.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-black text-white">Dónde se guardan los datos</h2>
          <p className="text-sm leading-relaxed">
            Los datos extraídos (transacciones, montos, categorías) se almacenan en una base de
            datos privada del usuario, con acceso restringido únicamente a su propia cuenta.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-black text-white">Revocar acceso</h2>
          <p className="text-sm leading-relaxed">
            El acceso a Gmail puede revocarse en cualquier momento desde{' '}
            <a
              href="https://myaccount.google.com/permissions"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#a3e635] underline"
            >
              myaccount.google.com/permissions
            </a>, o desconectando la cuenta directamente dentro de la app.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-black text-white">Contacto</h2>
          <p className="text-sm leading-relaxed">
            Esta aplicación es de uso personal y no público. Cualquier consulta puede dirigirse
            al desarrollador a través de la cuenta de Google asociada al proyecto.
          </p>
        </section>
      </div>
    </main>
  )
}
