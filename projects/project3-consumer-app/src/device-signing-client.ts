/**
 * Browser code shared by the customer app: keeps this phone's Ed25519 key in IndexedDB
 * (non-extractable, so the private key can't be read back out), signs API requests with it (deviceId:timestamp:nonce:body, matching dsa-device-auth),
 * and runs the one-time setup that links a bank account and creates a UPI ID.
 *
 * Expects a global `base` path prefix ("" or "/p3").
 */
export const DEVICE_SIGNING_CLIENT_JS = String.raw`
    const DEVICE_DB = "fintech-upi-device";
    function idb() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(DEVICE_DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    async function kvGet(key) {
      const db = await idb();
      return new Promise((resolve, reject) => {
        const r = db.transaction("kv").objectStore("kv").get(key);
        r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
      });
    }
    async function kvSet(key, value) {
      const db = await idb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put(value, key);
        tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
      });
    }
    async function kvClear() {
      const db = await idb();
      return new Promise((resolve) => { const tx = db.transaction("kv", "readwrite"); tx.objectStore("kv").clear(); tx.oncomplete = () => resolve(); });
    }
    function bufToB64(buf) { let s = ""; new Uint8Array(buf).forEach(b => s += String.fromCharCode(b)); return btoa(s); }
    async function sha256Hex(str) {
      const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
      return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, "0")).join("");
    }
    function spkiToPem(buf) { return "-----BEGIN PUBLIC KEY-----\n" + bufToB64(buf).match(/.{1,64}/g).join("\n") + "\n-----END PUBLIC KEY-----"; }
    async function postJson(path, body, headers) {
      const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(headers || {}) }, body: JSON.stringify(body) });
      let data = {}; try { data = await r.json(); } catch {}
      return { ok: r.ok, status: r.status, body: data };
    }
    /** Sends a request signed with this phone's key. */
    async function signedFetch(device, method, path, bodyObj) {
      const rawBody = bodyObj === undefined ? "" : JSON.stringify(bodyObj);
      const ts = Date.now();
      const nonce = "n_" + ts + "_" + Math.random().toString(36).slice(2, 10);
      const sig = await crypto.subtle.sign("Ed25519", device.privateKey, new TextEncoder().encode(device.deviceId + ":" + ts + ":" + nonce + ":" + rawBody));
      const headers = { "x-device-id": device.deviceId, "x-device-timestamp": String(ts), "x-device-nonce": nonce, "x-device-signature": bufToB64(sig) };
      if (bodyObj !== undefined) headers["content-type"] = "application/json";
      const r = await fetch(base + path, { method, headers, body: bodyObj === undefined ? undefined : rawBody });
      let data = {}; try { data = await r.json(); } catch {}
      return { ok: r.ok, status: r.status, body: data };
    }
    /** PIN proof for one transaction: HMAC-SHA256(key = txnNonce, sha256(salt:PIN)), as psp-backend verifies. */
    async function pinProof(device, rawPin) {
      const ch = await signedFetch(device, "POST", "/api/pin/challenge", { customerId: device.customerId });
      if (!ch.ok) throw new Error(ch.body.error || "Couldn't start the payment. Try again.");
      const pinHash = await sha256Hex(ch.body.pinSalt + ":" + rawPin);
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(ch.body.txnNonce), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(pinHash));
      return { txnNonce: ch.body.txnNonce, clientPinProofHex: Array.from(new Uint8Array(mac)).map(b => b.toString(16).padStart(2, "0")).join("") };
    }
    /** One-time setup after the SMS code is verified: bind key, set PIN, link account, create UPI ID. */
    async function completeSetup({ customer, onboardingToken, fullName, rawPin }) {
      const h = { "x-onboarding-token": onboardingToken };
      const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
      const spki = await crypto.subtle.exportKey("spki", kp.publicKey);
      const deviceId = "phone_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const steps = [
        ["/api/devices/bind", { customerId: customer.id, deviceId, publicKeyPem: spkiToPem(spki), deviceModel: navigator.userAgent.slice(0, 60) }, "We couldn't register this phone."],
        ["/api/pin/set", { customerId: customer.id, rawPin }, "We couldn't save your UPI PIN."]
      ];
      for (const [path, body, msg] of steps) {
        const r = await postJson(path, body, h);
        if (!r.ok) throw new Error(r.body.error || msg);
      }
      const link = await postJson("/api/accounts/link", { customerId: customer.id, bankId: "BANKA", accountNumber: "987654324521" }, h);
      if (!link.ok) throw new Error(link.body.error || "We couldn't link your bank account.");
      const handle = (fullName.split(/\s+/)[0] || "user").toLowerCase().replace(/[^a-z]/g, "").slice(0, 10) + "." + Date.now().toString().slice(-4);
      const vpa = await postJson("/api/vpas", { customerId: customer.id, linkedAccountId: link.body.id, handle }, h);
      if (!vpa.ok) throw new Error(vpa.body.error || "We couldn't create your UPI ID.");
      const device = { customerId: customer.id, deviceId, privateKey: kp.privateKey, vpa: vpa.body.vpa, name: fullName, mobile: customer.mobile_number, bank: "Bank A", accountMasked: "XXXX" + "987654324521".slice(-4) };
      await kvSet("device", device);
      return device;
    }
`;
