import nodemailer from 'nodemailer'
import { connect as connectTcp, isIP } from 'node:net'
import { connect as connectTls } from 'node:tls'

const confirmedPreAcceptanceSmtpCodes = new Set([
  'EAUTH',
  'EINVALIDHELO',
])

function providerError(error) {
  const wrapped = new Error('SMTP reminder delivery failed.')
  wrapped.code = typeof error?.code === 'string' ? error.code : 'SMTP_DELIVERY_FAILED'
  wrapped.deliveryOutcome = (
    error?.deliveryOutcome === 'confirmed-not-sent'
    || confirmedPreAcceptanceSmtpCodes.has(wrapped.code)
  ) ? 'confirmed-not-sent' : 'unknown'
  wrapped.permanent = wrapped.deliveryOutcome === 'confirmed-not-sent'
    && wrapped.code === 'SMTP_RECIPIENT_REJECTED'
  if (Number.isInteger(error?.responseCode)) wrapped.responseCode = error.responseCode
  return wrapped
}

export default class SmtpReminderEmailProvider {
  constructor(config, createTransport = nodemailer.createTransport, sendTimeoutMs = 45_000) {
    this.from = config?.from ?? null
    this.messageIdDomain = config?.from?.split('@').pop() ?? 'upath.invalid'
    this.createTransport = createTransport
    this.sendTimeoutMs = sendTimeoutMs
    this.transportOptions = config ? {
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: config.user
        ? { user: config.user, pass: config.password }
        : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    } : null
    this.activeTransports = new Set()
    this.activeSockets = new Set()
  }

  async sendReminder({ jobId, to, deadlineAt }) {
    if (!this.transportOptions) {
      const error = new Error('SMTP is not configured for consultation reminders.')
      error.code = 'SMTP_NOT_CONFIGURED'
      error.permanent = false
      error.deliveryOutcome = 'confirmed-not-sent'
      throw error
    }

    const sendSockets = new Set()
    const transporter = this.createTransport({
      ...this.transportOptions,
      getSocket: (options, callback) => {
        const socket = options.secure
          ? connectTls({
            host: options.host,
            port: options.port,
            ...(isIP(options.host) ? {} : { servername: options.host }),
          })
          : connectTcp({ host: options.host, port: options.port })
        sendSockets.add(socket)
        this.activeSockets.add(socket)
        socket.once('close', () => {
          sendSockets.delete(socket)
          this.activeSockets.delete(socket)
        })
        let callbackCompleted = false
        const finish = (error) => {
          if (callbackCompleted) return
          callbackCompleted = true
          clearTimeout(connectionTimer)
          socket.removeListener('connect', onConnect)
          socket.removeListener('secureConnect', onConnect)
          socket.removeListener('error', onError)
          if (error) callback(error)
          else callback(null, { connection: socket, secured: Boolean(options.secure) })
        }
        const onConnect = () => finish()
        const onError = (error) => finish(error)
        const connectionTimer = setTimeout(() => {
          const error = new Error('SMTP connection timed out.')
          error.code = 'ETIMEDOUT'
          socket.destroy()
          finish(error)
        }, 10_000)
        socket.once(options.secure ? 'secureConnect' : 'connect', onConnect)
        socket.once('error', onError)
      },
    })
    this.activeTransports.add(transporter)
    const delivery = Promise.resolve().then(() => transporter.sendMail({
        from: this.from,
        to,
        subject: 'Reminder: respond to your consultation time offer',
        text: [
          'A consultant is waiting for your response to a proposed consultation time.',
          `Please accept or decline before ${deadlineAt.toISOString()}.`,
          'Silence does not accept the offer; it expires if you do not respond.',
        ].join('\n\n'),
        messageId: `<consultation-reminder-${jobId}@${this.messageIdDomain}>`,
      }))
    let timeoutHandle
    let timedOut = false
    const waitForSocketClose = () => new Promise((resolve) => {
      if (sendSockets.size === 0) {
        resolve()
        return
      }
      let remaining = sendSockets.size
      for (const socket of [...sendSockets]) {
        socket.once('close', () => {
          remaining -= 1
          if (remaining === 0) resolve()
        })
      }
    })
    const boundedSocketCloseWait = (waitMs = 1_000) => Promise.race([
      waitForSocketClose(),
      new Promise((resolve) => setTimeout(resolve, waitMs)),
    ])
    const timeout = new Promise((_, reject) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true
        for (const socket of sendSockets) socket.destroy()
        try { transporter.close() } catch {}
        const error = new Error('SMTP reminder delivery timed out.')
        error.code = 'ETIMEDOUT'
        error.permanent = false
        error.deliveryOutcome = 'unknown'
        reject(error)
      }, this.sendTimeoutMs)
    })

    try {
      const result = await Promise.race([delivery, timeout])
      const accepted = Array.isArray(result?.accepted)
        && result.accepted.some((address) => String(address).toLowerCase() === to.toLowerCase())
      if (!accepted) {
        const rejected = Array.isArray(result?.rejected)
          ? result.rejected.some((address) => String(address).toLowerCase() === to.toLowerCase())
          : false
        const permanentRecipientResponse = Number.isInteger(result?.responseCode)
          && result.responseCode >= 500
          && result.responseCode < 600
          && rejected
        if (permanentRecipientResponse) {
          const error = new Error('SMTP permanently rejected the reminder recipient.')
          error.code = 'SMTP_RECIPIENT_REJECTED'
          error.deliveryOutcome = 'confirmed-not-sent'
          error.permanent = true
          error.responseCode = result.responseCode
          throw error
        }
        const error = new Error('SMTP recipient acceptance is unknown.')
        error.code = 'SMTP_ACCEPTANCE_UNKNOWN'
        error.deliveryOutcome = 'unknown'
        error.permanent = false
        throw error
      }
      return { ...result, deliveryOutcome: 'confirmed-sent' }
    } catch (error) {
      if (timedOut) {
        await boundedSocketCloseWait()
        await Promise.race([
          delivery.catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 250)),
        ])
      }
      if (error?.code === 'SMTP_RECIPIENT_NOT_ACCEPTED') throw error
      throw providerError(error)
    } finally {
      clearTimeout(timeoutHandle)
      try { transporter.close() } catch {}
      this.activeTransports.delete(transporter)
    }
  }

  close() {
    for (const socket of this.activeSockets) socket.destroy()
    for (const transporter of this.activeTransports) {
      try { transporter.close() } catch {}
    }
  }
}
