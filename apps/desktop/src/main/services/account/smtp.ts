/**
 * Small SMTP client for sending verification codes. QQ Mail uses implicit TLS
 * (port 465, smtp.secure=true); STARTTLS is supported for servers that offer it.
 * The host, port, account and authorization code all come from configuration.
 */
import { randomUUID } from 'node:crypto'
import { connect as netConnect, type Socket } from 'node:net'
import { connect as tlsConnect, type TLSSocket } from 'node:tls'
import type { SmtpSettings } from './config'

export interface SmtpReply {
  code: number
  text: string
}

export interface SmtpMessage {
  to: string
  subject: string
  text: string
}

export interface VerificationMailInput {
  from: string
  to: string
  code: string
  ttlMinutes: number
  appName?: string
  date?: Date
  messageId?: string
}

function encodeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

function wrapBase64(value: string): string {
  const encoded = Buffer.from(value, 'utf8').toString('base64')
  const lines: string[] = []
  for (let index = 0; index < encoded.length; index += 76) lines.push(encoded.slice(index, index + 76))
  return lines.join('\r\n')
}

export function buildVerificationEmail(input: VerificationMailInput): string {
  const appName = input.appName ?? 'MossStudio'
  const subject = `【${appName}】登录验证码 ${input.code}`
  const date = (input.date ?? new Date()).toUTCString()
  const messageId = input.messageId ?? `<${randomUUID()}@mossstudio.local>`
  const body = [
    '你好：',
    '',
    `你正在登录 ${appName}，验证码是：${input.code}`,
    '',
    `验证码 ${input.ttlMinutes} 分钟内有效。如果这不是你本人的操作，请忽略这封邮件。`,
    '',
  ].join('\r\n')
  const headers = [
    `From: ${input.from}`,
    `To: ${input.to}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${date}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ]
  return `${headers.join('\r\n')}\r\n\r\n${wrapBase64(body)}\r\n`
}

export function buildMessageText(from: string, message: SmtpMessage): string {
  const headers = [
    `From: ${from}`,
    `To: ${message.to}`,
    `Subject: ${encodeHeader(message.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@mossstudio.local>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ]
  return `${headers.join('\r\n')}\r\n\r\n${wrapBase64(`${message.text}\r\n`)}`
}

function envelopeAddress(value: string): string {
  const match = /<([^<>]+)>/.exec(value)
  return (match?.[1] ?? value).trim()
}

/** RFC 5321 dot-stuffing for DATA lines, always CRLF terminated. */
export function dotStuff(content: string): string {
  return content
    .replace(/\r?\n/g, '\r\n')
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n')
}

class SmtpSession {
  socket: Socket | null = null
  private buffer = ''
  private currentLines: string[] = []
  private replies: SmtpReply[] = []
  private waiter: { resolve: (reply: SmtpReply) => void; reject: (error: Error) => void } | null = null
  private failure: Error | null = null

  attach(socket: Socket): void {
    this.detach()
    this.socket = socket
    this.buffer = ''
    this.currentLines = []
    this.replies = []
    this.failure = null
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => this.onData(chunk))
    socket.on('error', (error: Error) => this.fail(new Error(`SMTP 连接错误：${error.message}`)))
    socket.on('close', () => {
      if (this.waiter) this.fail(new Error('SMTP 连接已关闭'))
    })
  }

  detach(): void {
    if (!this.socket) return
    this.socket.removeAllListeners('data')
    this.socket.removeAllListeners('error')
    this.socket.removeAllListeners('close')
  }

  private fail(error: Error): void {
    this.failure = error
    if (this.waiter) {
      const waiter = this.waiter
      this.waiter = null
      waiter.reject(error)
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '')
      this.buffer = this.buffer.slice(index + 1)
      this.currentLines.push(line)
      if (/^\d{3} /.test(line)) {
        const reply: SmtpReply = { code: Number.parseInt(line.slice(0, 3), 10), text: this.currentLines.join('\n') }
        this.currentLines = []
        const waiter = this.waiter
        this.waiter = null
        if (waiter) waiter.resolve(reply)
        else this.replies.push(reply)
      }
      index = this.buffer.indexOf('\n')
    }
  }

  readReply(): Promise<SmtpReply> {
    const queued = this.replies.shift()
    if (queued) return Promise.resolve(queued)
    if (this.failure) return Promise.reject(this.failure)
    return new Promise<SmtpReply>((resolve, reject) => {
      this.waiter = { resolve, reject }
    })
  }

  async command(text: string, expect: number[]): Promise<SmtpReply> {
    if (!this.socket) throw new Error('SMTP 尚未连接')
    this.socket.write(`${text}\r\n`)
    const reply = await this.readReply()
    if (!expect.includes(reply.code)) throw new Error(`SMTP 命令失败：${reply.text}`)
    return reply
  }

  close(): void {
    const socket = this.socket
    this.socket = null
    if (!socket) return
    this.detach()
    // The peer can still reset the connection after end(); keep a listener so it stays handled.
    socket.on('error', () => undefined)
    try {
      socket.end()
    } catch {
      // already closed
    }
  }
}

/** Send one already-composed RFC 5322 message. */
export async function sendRawMail(config: SmtpSettings, to: string, content: string, options: { timeoutMs?: number } = {}): Promise<void> {
  if (!config.host || !config.user || !config.pass) throw new Error('SMTP 配置不完整')
  const timeoutMs = options.timeoutMs ?? 20_000
  const session = new SmtpSession()
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      reject(new Error('SMTP 发送超时，请检查网络和发信配置'))
    }, timeoutMs)
  })
  const run = async (): Promise<void> => {
    const socket = config.secure
      ? tlsConnect({ host: config.host, port: config.port, servername: config.host })
      : netConnect({ host: config.host, port: config.port })
    session.attach(socket)
    if (config.secure) {
      await new Promise<void>((resolve, reject) => {
        const tlsSocket = socket as TLSSocket
        tlsSocket.once('secureConnect', () => resolve())
        tlsSocket.once('error', (error: Error) => reject(new Error(`SMTP 连接错误：${error.message}`)))
      })
    }
    const greeting = await session.readReply()
    if (greeting.code !== 220) throw new Error(`SMTP 服务未就绪：${greeting.text}`)
    const ehlo = await session.command('EHLO mossstudio.local', [250])
    if (!config.secure && /\bSTARTTLS\b/i.test(ehlo.text)) {
      await session.command('STARTTLS', [220])
      const plain = session.socket
      if (!plain) throw new Error('SMTP 连接已断开')
      session.detach()
      const upgraded = await new Promise<Socket>((resolve, reject) => {
        const tlsSocket = tlsConnect({ socket: plain, servername: config.host }, () => resolve(tlsSocket))
        tlsSocket.once('error', (error: Error) => reject(error))
      })
      session.attach(upgraded)
      await session.command('EHLO mossstudio.local', [250])
    }
    if (config.user) {
      await session.command('AUTH LOGIN', [334])
      await session.command(Buffer.from(config.user, 'utf8').toString('base64'), [334])
      await session.command(Buffer.from(config.pass, 'utf8').toString('base64'), [235])
    }
    const from = envelopeAddress(config.from || config.user)
    await session.command(`MAIL FROM:<${from}>`, [250])
    await session.command(`RCPT TO:<${envelopeAddress(to)}>`, [250, 251])
    await session.command('DATA', [354])
    if (!session.socket) throw new Error('SMTP 连接已断开')
    session.socket.write(`${dotStuff(content).replace(/\r\n$/, '')}\r\n.\r\n`)
    const accepted = await session.readReply()
    if (accepted.code !== 250) throw new Error(`SMTP 投递失败：${accepted.text}`)
    session.socket?.write('QUIT\r\n')
  }
  try {
    await Promise.race([run(), timeout])
  } finally {
    if (timer) clearTimeout(timer)
    if (timedOut) session.socket?.destroy()
    session.close()
  }
}

export async function sendMail(config: SmtpSettings, message: SmtpMessage, options: { timeoutMs?: number } = {}): Promise<void> {
  const content = buildMessageText(config.from || config.user, message)
  await sendRawMail(config, message.to, content, options)
}

export async function sendVerificationMail(
  config: SmtpSettings,
  input: { to: string; code: string; ttlMinutes: number; appName?: string },
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const content = buildVerificationEmail({
    from: config.from || config.user,
    to: input.to,
    code: input.code,
    ttlMinutes: input.ttlMinutes,
    appName: input.appName ?? 'MossStudio',
  })
  await sendRawMail(config, input.to, content, options)
}
