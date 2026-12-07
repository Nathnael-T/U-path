import nodemailer from 'nodemailer'

const permanentSmtpCodes = new Set([
  'EAUTH',
  'EENVELOPE',
  'EMESSAGE',
  'EINVALIDHELO',
  'EINVALIDDATA',
])

function providerError(error) {
  const wrapped = new Error('SMTP reminder delivery failed.')
  wrapped.code = typeof error?.code === 'string' ? error.code : 'SMTP_DELIVERY_FAILED'
  wrapped.permanent = Number.isInteger(error?.responseCode)
    ? error.responseCode >= 500
    : permanentSmtpCodes.has(wrapped.code)
  if (Number.isInteger(error?.responseCode)) wrapped.responseCode = error.responseCode
  return wrapped
}

export default class SmtpReminderEmailProvider {
  constructor(config, createTransport = nodemailer.createTransport) {
    this.from = config?.from ?? null
    this.messageIdDomain = config?.from?.split('@').pop() ?? 'upath.invalid'
    this.transporter = config
      ? createTransport({
          host: config.host,
          port: config.port,
          secure: config.secure,
          auth: config.user
            ? { user: config.user, pass: config.password }
            : undefined,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 20_000,
        })
      : null
  }

  async sendReminder({ jobId, to, deadlineAt }) {
    if (!this.transporter) {
      const error = new Error('SMTP is not configured for consultation reminders.')
      error.code = 'SMTP_NOT_CONFIGURED'
      error.permanent = false
      throw error
    }

    try {
      const result = await this.transporter.sendMail({
        from: this.from,
        to,
        subject: 'Reminder: respond to your consultation time offer',
        text: [
          'A consultant is waiting for your response to a proposed consultation time.',
          `Please accept or decline before ${deadlineAt.toISOString()}.`,
          'Silence does not accept the offer; it expires if you do not respond.',
        ].join('\n\n'),
        messageId: `<consultation-reminder-${jobId}@${this.messageIdDomain}>`,
      })
      const accepted = Array.isArray(result?.accepted)
        && result.accepted.some((address) => String(address).toLowerCase() === to.toLowerCase())
      if (!accepted) {
        const error = new Error('SMTP did not accept the reminder recipient.')
        error.code = 'SMTP_RECIPIENT_NOT_ACCEPTED'
        error.permanent = Number.isInteger(result?.responseCode) && result.responseCode >= 500
        throw error
      }
      return result
    } catch (error) {
      if (error?.code === 'SMTP_RECIPIENT_NOT_ACCEPTED') throw error
      throw providerError(error)
    }
  }

  close() {
    this.transporter?.close()
  }
}
