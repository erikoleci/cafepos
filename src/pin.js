'use strict';
// Kodi i shpejtë i hyrjes (PIN): 1–8 shifra (sa të dojë lokali), unik brenda lokalit.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let key = null;
function secret() {
  if (key) return key;
  let s = process.env.APP_SECRET;
  if (!s) {
    const f = process.env.APP_SECRET_FILE || path.join(__dirname, '..', 'data', '.secret');
    if (fs.existsSync(f)) s = fs.readFileSync(f, 'utf8').trim();
    else { fs.mkdirSync(path.dirname(f), { recursive: true }); s = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, s, { mode: 0o600 }); }
  }
  key = crypto.createHash('sha256').update('pin:' + s).digest();
  return key;
}
const PIN_RE = /^\d{1,8}$/;
const pinLookup = (businessId, pin) => crypto.createHmac('sha256', secret()).update(`${businessId}:${pin}`).digest('hex');
// kode shumë të lehta për t'u gjetur nga dikush tjetër
const WEAK = new Set(['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1234', '4321', '1212', '0123', '9876']);
module.exports = { PIN_RE, pinLookup, WEAK };
