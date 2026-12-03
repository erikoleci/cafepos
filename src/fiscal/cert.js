'use strict';
// Certifikata elektronike (.p12) e tatimpaguesit: ruajtje e enkriptuar dhe leximi i çelësit.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const forge = require('node-forge');

let secretCache = null;
/** Çelësi i enkriptimit: APP_SECRET nga mjedisi ose një skedar që krijohet një herë. */
function secret() {
  if (secretCache) return secretCache;
  let s = process.env.APP_SECRET;
  if (!s) {
    const f = process.env.APP_SECRET_FILE || path.join(__dirname, '..', '..', 'data', '.secret');
    if (fs.existsSync(f)) s = fs.readFileSync(f, 'utf8').trim();
    else {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      s = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(f, s, { mode: 0o600 });
    }
  }
  secretCache = crypto.createHash('sha256').update(s).digest();
  return secretCache;
}
function encrypt(buf) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', secret(), iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: enc.toString('base64') };
}
function decrypt(o) {
  const d = crypto.createDecipheriv('aes-256-gcm', secret(), Buffer.from(o.iv, 'base64'));
  d.setAuthTag(Buffer.from(o.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(o.data, 'base64')), d.final()]);
}

/** Lexon .p12: kthen çelësin privat (PEM), certifikatën (PEM + DER base64) dhe të dhënat. */
function parseP12(p12Buffer, password) {
  let p12;
  try {
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(p12Buffer.toString('binary')));
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
  } catch (e) {
    const err = new Error('Certifikata nuk u hap: skedari ose fjalëkalimi është i gabuar.'); err.status = 400; throw err;
  }
  const keyBag = (p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || [])[0]
    || (p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || [])[0];
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  if (!keyBag || !certBags.length) { const err = new Error('Certifikata nuk përmban çelës privat.'); err.status = 400; throw err; }
  // certifikata që i përket çelësit privat
  const pub = forge.pki.setRsaPublicKey(keyBag.key.n, keyBag.key.e);
  const certBag = certBags.find(b => b.cert && b.cert.publicKey.n.equals(pub.n)) || certBags[0];
  const cert = certBag.cert;
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  const subject = cert.subject.attributes.map(a => `${a.shortName || a.name}=${a.value}`).join(', ');
  return {
    keyPem: forge.pki.privateKeyToPem(keyBag.key),
    certPem: forge.pki.certificateToPem(cert),
    certB64: forge.util.encode64(der),
    subject, validFrom: cert.validity.notBefore.toISOString(), validTo: cert.validity.notAfter.toISOString(),
  };
}

module.exports = { encrypt, decrypt, parseP12 };
