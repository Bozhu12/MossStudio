import { createServer, type Server, type Socket } from 'node:net'
import { describe, expect, it } from 'vitest'
import { buildVerificationEmail, dotStuff, sendVerificationMail } from '@main/services/account/smtp'

function decodeBody(mail: string): string {
  const [, body = ''] = mail.split('\r\n\r\n')
  return Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8')
}

describe('verification mail content', () => {
  it('builds a UTF-8 base64 mail carrying the code and TTL', () => {
    const mail = buildVerificationEmail({
      from: 'sender@qq.com',
      to: 'dest@example.com',
      code: '123456',
      ttlMinutes: 10,
      date: new Date('2026-12-31T12:00:00.000Z'),
      messageId: '<fixed@mossstudio.local>',
    })
    expect(mail).toContain('From: sender@qq.com\r\n')
    expect(mail).toContain('To: dest@example.com\r\n')
    expect(mail).toContain('Subject: =?UTF-8?B?')
    expect(mail).toContain('Content-Transfer-Encoding: base64')
    expect(mail).toContain('Message-ID: <fixed@mossstudio.local>')
    const body = decodeBody(mail)
    expect(body).toContain('123456')
    expect(body).toContain('10 分钟')
    expect(body).toContain('MossStudio')
  })

  it('dot-stuffs lines for the DATA command', () => {
    expect(dotStuff('a\r\n.b\r\n..c')).toBe('a\r\n..b\r\n...c')
  })
})

interface FakeSmtp {
  port: number
  commands: string[]
  usernames: string[]
  passwords: string[]
  data: string
  close(): Promise<void>
}

async function startFakeSmtp(): Promise<FakeSmtp> {
  const state: FakeSmtp = {
    port: 0,
    commands: [],
    usernames: [],
    passwords: [],
    data: '',
    close: async () => undefined,
  }
  const sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => undefined)
    socket.setEncoding('utf8')
    socket.write('220 fake ESMTP ready\r\n')
    let buffer = ''
    let dataMode = false
    let authStep = 0
    let pendingData = ''
    socket.on('data', (chunk: string) => {
      buffer += chunk
      let index = buffer.indexOf('\r\n')
      while (index >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        if (dataMode) {
          if (line === '.') {
            dataMode = false
            state.data = pendingData
            socket.write('250 2.0.0 queued\r\n')
          } else {
            pendingData += `${line.startsWith('..') ? line.slice(1) : line}\r\n`
          }
        } else if (authStep === 1) {
          state.usernames.push(Buffer.from(line, 'base64').toString('utf8'))
          authStep = 2
          socket.write('334 UGFzc3dvcmQ6\r\n')
        } else if (authStep === 2) {
          state.passwords.push(Buffer.from(line, 'base64').toString('utf8'))
          authStep = 0
          socket.write('235 2.7.0 Authentication successful\r\n')
        } else {
          state.commands.push(line)
          if (line.startsWith('EHLO')) socket.write('250-fake\r\n250 AUTH LOGIN\r\n')
          else if (line === 'AUTH LOGIN') {
            authStep = 1
            socket.write('334 VXNlcm5hbWU6\r\n')
          } else if (line.startsWith('MAIL FROM:')) socket.write('250 2.1.0 OK\r\n')
          else if (line.startsWith('RCPT TO:')) socket.write('250 2.1.5 OK\r\n')
          else if (line === 'DATA') {
            dataMode = true
            pendingData = ''
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n')
          } else if (line === 'QUIT') socket.write('221 Bye\r\n')
          else socket.write('500 unknown\r\n')
        }
        index = buffer.indexOf('\r\n')
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  state.port = address.port
  state.close = async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return state
}

describe('SMTP send', () => {
  it('authenticates and delivers a verification mail through a plain SMTP server', async () => {
    const smtp = await startFakeSmtp()
    try {
      await sendVerificationMail(
        { host: '127.0.0.1', port: smtp.port, secure: false, user: 'sender@qq.com', pass: 'auth-code', from: 'sender@qq.com' },
        { to: 'dest@example.com', code: '654321', ttlMinutes: 10 },
        { timeoutMs: 5000 },
      )
      expect(smtp.usernames).toEqual(['sender@qq.com'])
      expect(smtp.passwords).toEqual(['auth-code'])
      expect(smtp.commands).toContain('MAIL FROM:<sender@qq.com>')
      expect(smtp.commands).toContain('RCPT TO:<dest@example.com>')
      expect(decodeBody(smtp.data)).toContain('654321')
    } finally {
      await smtp.close()
    }
  })

  it('fails with a clear error when the server is unreachable', async () => {
    await expect(
      sendVerificationMail(
        { host: '127.0.0.1', port: 1, secure: false, user: 'u@example.com', pass: 'p', from: 'u@example.com' },
        { to: 'dest@example.com', code: '000000', ttlMinutes: 10 },
        { timeoutMs: 2000 },
      ),
    ).rejects.toThrow(/SMTP|ECONNREFUSED/)
  })
})
