import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accountAddress, allowedConnection, decryptConnection, encryptConnection, matchesProof, proof, smtpHosts,
  type SmtpConnection,
} from '../src/lib/notifications/smtp-config';
import { sendSmtp } from '../src/lib/notifications/smtp';

// Neither resolving a host nor opening a socket is permitted in these tests.
const client = vi.hoisted(() => ({
  lookup: vi.fn(), create: vi.fn(), send: vi.fn(), close: vi.fn(),
}));
vi.mock('node:dns/promises', () => ({lookup: client.lookup}));
vi.mock('nodemailer', () => ({default: {createTransport: client.create}}));

const mail: SmtpConnection = {
  host: 'smtp.example.test', port: 465, tls: 'implicit', username: 'sender',
  password: 'synthetic_app_password', sender: 'sender@example.test',
};
const recipient = 'owner+test@example.test';
const message = () => sendSmtp(mail, recipient, 'PCP test', 'Synthetic notification.');

beforeEach(() => {
  vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
  vi.stubEnv('PCP_SMTP_ALLOWED_HOSTS', 'SMTP.EXAMPLE.TEST, smtp.example.test, ,smtp.localhost,0.0.0.0,*.test');
  client.lookup.mockResolvedValue([{family: 4, address: '93.184.216.34'}]);
  client.create.mockReturnValue({sendMail: client.send, close: client.close});
  client.send.mockResolvedValue({accepted: [recipient], rejected: []});
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe('SMTP enrollment', () => {
  it('accepts exact approved hosts, matching TLS mode and one plain mailbox', () => {
    expect(smtpHosts().filter(value => value === mail.host)).toHaveLength(1);
    for (const host of ['smtp.localhost', '0.0.0.0', '*.test', 'wrong.test', 'smtp.example.test.local',
      'smtp.example.test:465', 'https://smtp.example.test', '127.0.0.1', 'localhost']) {
      expect(allowedConnection.safeParse({...mail, host}).success).toBe(false);
    }
    expect(allowedConnection.safeParse(mail).success).toBe(true);
    expect(allowedConnection.safeParse({...mail, port: 587, tls: 'starttls'}).success).toBe(true);
    for (const patch of [{port: 587}, {port: 25}, {tls: 'starttls'}, {password: ''}, {username: 'bad\nname'},
      {password: 'bad\rpassword'}, {from: 'someone@example.test'}, {to: recipient}, {attachments: []}]) {
      expect(allowedConnection.safeParse({...mail, ...patch}).success).toBe(false);
    }
    for (const value of [null, '', 'Name <a@example.test>', 'a@example.test,b@example.test',
      'foo@example.test\nCc: copy@example.test', '"quoted"@example.test']) {
      expect(accountAddress(value)).toBeNull();
      expect(allowedConnection.safeParse({...mail, sender: value}).success).toBe(false);
    }
    expect(accountAddress(recipient)).toBe(recipient);
  });

  it('binds secrets and challenges to one user, encrypted connection and mailbox', () => {
    const first = encryptConnection('owner', mail);
    const second = encryptConnection('owner', mail);
    expect(first).not.toEqual(second);
    expect(first).not.toContain(mail.password);
    expect(decryptConnection('owner', first)).toEqual(mail);
    expect(decryptConnection('other', first)).toBeNull();
    expect(decryptConnection('owner', (first[0] === 'a' ? 'b' : 'a') + first.slice(1))).toBeNull();
    const hash = proof('owner', first, recipient, '000001');
    expect(matchesProof(hash, proof('owner', first, recipient, '000001'))).toBe(true);
    for (const invalid of [proof('owner', second, recipient, '000001'), proof('other', first, recipient, '000001'),
      proof('owner', first, 'other@example.test', '000001'), proof('owner', first, recipient, '000002'),
      proof('owner', first, recipient)]) {
      expect(matchesProof(hash, invalid)).toBe(false);
    }
    expect(matchesProof(null, hash)).toBe(false);
    expect(matchesProof('malformed', hash)).toBe(false);
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    expect(decryptConnection('owner', first)).toBeNull();
    vi.stubEnv('PCP_INSTANCE_SECRET', '');
    expect(() => encryptConnection('owner', mail)).toThrow();
    expect(decryptConnection('owner', first)).toBeNull();
  });
});

describe('SMTP transport', () => {
  it.each([465, 587] as const)('pins public DNS and verifies the original TLS name on port %i', async port => {
    expect(await sendSmtp({...mail, port, tls: port === 465 ? 'implicit' : 'starttls'}, recipient, 'PCP', 'Hello')).toBe('sent');
    expect(client.lookup).toHaveBeenCalledTimes(1);
    expect(client.lookup).toHaveBeenCalledWith(mail.host, {family: 4, all: true, verbatim: true});
    expect(client.create).toHaveBeenCalledWith(expect.objectContaining({
      host: '93.184.216.34', port, secure: port === 465, requireTLS: true, logger: false, debug: false,
      tls: expect.objectContaining({servername: mail.host, minVersion: 'TLSv1.2', rejectUnauthorized: true}),
      disableFileAccess: true, disableUrlAccess: true,
    }));
    expect(client.send).toHaveBeenCalledWith({
      from: {name: 'PCP', address: mail.sender}, to: {name: '', address: recipient},
      envelope: {from: mail.sender, to: [recipient]}, subject: 'PCP', text: 'Hello',
    });
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  it('checks the allowlist, recipient and subject before even looking up the destination', async () => {
    vi.stubEnv('PCP_SMTP_ALLOWED_HOSTS', '');
    expect(await message()).toBe('blocked');
    vi.stubEnv('PCP_SMTP_ALLOWED_HOSTS', mail.host);
    expect(await sendSmtp(mail, recipient + ',extra@example.test', 'PCP', 'Hello')).toBe('blocked');
    expect(await sendSmtp(mail, recipient, 'PCP\r\nCc: extra@example.test', 'Hello')).toBe('blocked');
    expect(client.lookup).not.toHaveBeenCalled();
    expect(client.create).not.toHaveBeenCalled();
  });

  it('rejects mixed DNS answers, non-public IPs and empty answers', async () => {
    client.lookup.mockResolvedValueOnce([]);
    expect(await message()).toBe('blocked');
    for (const address of ['0.0.0.0', '127.0.0.1', '169.254.169.254', '10.1.2.3', '172.31.255.255',
      '192.168.0.1', '100.64.0.0', '192.0.0.1', '192.0.2.1', '192.88.99.1', '198.18.0.1',
      '198.51.100.8', '203.0.113.4', '224.0.0.1', '255.255.255.255', '::1', '::ffff:127.0.0.1']) {
      client.lookup.mockResolvedValueOnce([{address: '93.184.216.34'}, {address}]);
      expect(await message(), address).toBe('blocked');
    }
    expect(client.create).not.toHaveBeenCalled();
  });

  it('bounds DNS waits and treats an absent answer as a temporary failure', async () => {
    vi.useFakeTimers();
    client.lookup.mockReturnValueOnce(new Promise(() => {}));
    const pending = message();
    await vi.advanceTimersByTimeAsync(3001);
    expect(await pending).toBe('retry');
    expect(client.create).not.toHaveBeenCalled();
  });

  it('handles provider errors without exposing their text or retrying permanent failures', async () => {
    for (const [failure, status] of [
      [{code: 'EAUTH'}, 'auth'], [{code: 'ETLS'}, 'tls'], [{code: 'ERR_TLS_CERT_ALTNAME_INVALID'}, 'tls'],
      [{responseCode: 550}, 'rejected'], [{responseCode: 451}, 'retry'], [{code: 'ETIMEDOUT'}, 'retry'],
    ] as const) {
      client.send.mockRejectedValueOnce({...failure, message: mail.password});
      expect(await message()).toBe(status);
    }
    client.send.mockResolvedValueOnce({accepted: ['someone@example.test'], rejected: []});
    expect(await message()).toBe('rejected');
    client.send.mockResolvedValueOnce({accepted: [recipient], rejected: ['someone@example.test']});
    expect(await message()).toBe('rejected');
    expect(client.close).toHaveBeenCalledTimes(client.send.mock.calls.length);
  });
});
