import { lookup } from 'node:dns/promises';
import { isIPv4 } from 'node:net';
import nodemailer from 'nodemailer';
import { accountAddress, allowedConnection, type SmtpConnection } from './smtp-config';

export const smtpDetail = {
  sent: 'SMTP accepted the email.',
  retry: 'Temporary SMTP connection or delivery error.',
  rejected: 'SMTP rejected the email. Check the sender and account settings.',
  blocked: 'This SMTP server is unavailable or its address is not permitted.',
  tls: 'Could not establish a verified TLS connection to SMTP.',
  auth: 'SMTP authentication failed. Check the saved credentials.',
  invalid: 'Check the verified recipient and ask an administrator to check the SMTP sender.',
};
export type SmtpResult = keyof typeof smtpDetail;

// Use IPv4 only. Reject the entire answer set on mixed ownership, including
// local, documentation, benchmarking, shared and reserved address space.
function publicAddress(address:string) {
  if (!isIPv4(address)) return false;
  const [a,b,c] = address.split('.').map(Number);
  return a !== 0 && a !== 10 && a !== 127 && a < 224
    && !(a === 100 && b >= 64 && b <= 127)
    && !(a === 169 && b === 254)
    && !(a === 172 && b >= 16 && b <= 31)
    && !(a === 192 && (b === 168 || (b === 0 && [0,2].includes(c)) || (b === 88 && c === 99)))
    && !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    && !(a === 203 && b === 0 && c === 113);
}

async function destination(host:string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const addresses = await Promise.race([
      lookup(host,{family:4,all:true,verbatim:true}),
      new Promise<never>((_,reject) => { timer = setTimeout(() => reject(new Error('DNS timeout')),3000); }),
    ]);
    return addresses.length && addresses.every(row => publicAddress(row.address)) ? addresses[0].address : null;
  } finally { clearTimeout(timer); }
}

// This is the only outbound SMTP path, including verification and test mail.
// Resolve once, then connect to that numeric address with SNI and certificate
// verification bound to the original, operator-approved hostname.
export async function sendSmtp(
  config:SmtpConnection, recipient:string, subject:string, text:string,
): Promise<SmtpResult> {
  const parsed = allowedConnection.safeParse(config);
  if (!parsed.success || !accountAddress(recipient)
      || /[\r\n\x00]/.test(subject)) return 'blocked';
  config = parsed.data;
  try {
    const address = await destination(config.host);
    if (!address) return 'blocked';
    const options = {
      host:address, port:config.port, secure:config.port === 465, requireTLS:true,
      name:'pcp.local', tls:{servername:config.host, minVersion:'TLSv1.2' as const, rejectUnauthorized:true},
      auth:{user:config.username, pass:config.password},
      connectionTimeout:4000, greetingTimeout:4000, socketTimeout:6000,
      disableFileAccess:true, disableUrlAccess:true, logger:false as const, debug:false,
    };
    const transport = nodemailer.createTransport(options);
    try {
      const result = await transport.sendMail({
        from:{name:'PCP', address:config.sender}, to:{name:'', address:recipient},
        envelope:{from:config.sender, to:[recipient]}, subject, text,
      });
      return result.accepted?.length === 1 && result.accepted[0] === recipient
        && !result.rejected?.length ? 'sent' : 'rejected';
    } finally { transport.close(); }
  } catch (error) {
    // A server reply may echo usernames, addresses or credentials.
    const {code,responseCode} = (error ?? {}) as {code?:string; responseCode?:number};
    if (code === 'EAUTH') return 'auth';
    if (code === 'ETLS' || /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code ?? '')) return 'tls';
    if (responseCode && responseCode >= 500) return 'rejected';
    return 'retry';
  }
}
