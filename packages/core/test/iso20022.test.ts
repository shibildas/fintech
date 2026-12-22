import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPacs002StatusReport,
  buildPacs008FromPayment,
  iso20022AmountToPaise,
  mapIso8583ToIso20022Status,
  paiseToIso20022Amount,
  parsePacs008Xml,
  serializePacs002Xml,
  serializePacs008Xml,
} from "../src/index.ts";

test("ISO 20022 exact integer-paise formatting and parsing reject floats and preserve precision", () => {
  assert.equal(paiseToIso20022Amount(150_050), "1500.50");
  assert.equal(paiseToIso20022Amount(5), "0.05");
  assert.equal(iso20022AmountToPaise("1500.50"), 150_050);
  assert.equal(iso20022AmountToPaise("100"), 10_000);
  assert.equal(iso20022AmountToPaise("100.5"), 10_050);

  assert.throws(() => paiseToIso20022Amount(10.5), /positive integer/);
  assert.throws(() => paiseToIso20022Amount(0), /positive integer/);
  assert.throws(() => iso20022AmountToPaise("10.999"), /Invalid ISO 20022 decimal/);
});

test("ISO 20022 pacs.008 XML serialization and parsing round-trip with XML escaping", () => {
  const msg = buildPacs008FromPayment({
    msgId: "MSG-ISO20022-001",
    endToEndId: "E2E-ORDER-99",
    txId: "RRN-202612220001",
    amountPaise: 249_975,
    currency: "INR",
    debtor: {
      name: "Anita & Co <Retail>",
      accountId: "anita@psp1",
      agentBicOrIfsc: "BNKA0001001",
    },
    creditor: {
      name: "Acme Coffee Shop",
      accountId: "shop@psp2",
      agentBicOrIfsc: "BNKB0001002",
    },
    remittanceInfo: "Invoice #42 & GST",
    createdAtIso: "2026-12-22T09:00:00.000Z",
  });

  const xml = serializePacs008Xml(msg);
  assert.match(xml, /urn:iso:std:iso:20022:tech:xsd:pacs\.008\.001\.08/);
  assert.match(xml, /<IntrBkSttlmAmt Ccy="INR">2499\.75<\/IntrBkSttlmAmt>/);
  assert.match(xml, /Anita &amp; Co &lt;Retail&gt;/);

  const parsed = parsePacs008Xml(xml);
  assert.deepEqual(parsed, msg);
});

test("ISO 20022 pacs.002 status report maps ISO 8583 codes accurately", () => {
  assert.equal(mapIso8583ToIso20022Status("00").txSts, "ACSC");
  assert.deepEqual(mapIso8583ToIso20022Status("51"), {
    txSts: "RJCT",
    reasonCode: "AM04",
    info: "InsufficientFunds",
  });
  assert.equal(mapIso8583ToIso20022Status("68").txSts, "PDNG");

  const report = buildPacs002StatusReport({
    msgId: "STS-001",
    originalMsgId: "MSG-ISO20022-001",
    originalEndToEndId: "E2E-ORDER-99",
    originalTxId: "RRN-202612220001",
    iso8583ResponseCode: "51",
    createdAtIso: "2026-12-22T09:00:01.000Z",
  });
  const xml = serializePacs002Xml(report);
  assert.match(xml, /<TxSts>RJCT<\/TxSts>/);
  assert.match(xml, /<Cd>AM04<\/Cd>/);
});

test("ISO 20022 puts an IFSC in ClrSysMmbId (INFSC), a BIC in BICFI, and includes mandatory headers", () => {
  const msg = buildPacs008FromPayment({
    msgId: "MSG-AGENTS-1",
    endToEndId: "E2E-AGENTS-1",
    txId: "TX-AGENTS-1",
    amountPaise: 10_000,
    debtor: { name: "Anita", accountId: "111", agentBicOrIfsc: "BNKA0001001" },
    creditor: { name: "Supplier GmbH", accountId: "DE89", agentBicOrIfsc: "DEUTDEFF" },
  });
  const xml = serializePacs008Xml(msg);
  assert.match(
    xml,
    /<DbtrAgt><FinInstnId><ClrSysMmbId><ClrSysId><Cd>INFSC<\/Cd><\/ClrSysId><MmbId>BNKA0001001<\/MmbId><\/ClrSysMmbId><\/FinInstnId><\/DbtrAgt>/
  );
  assert.match(xml, /<CdtrAgt><FinInstnId><BICFI>DEUTDEFF<\/BICFI><\/FinInstnId><\/CdtrAgt>/);
  assert.match(
    xml,
    /<NbOfTxs>1<\/NbOfTxs>\s*<SttlmInf><SttlmMtd>CLRG<\/SttlmMtd><\/SttlmInf>\s*<\/GrpHdr>/
  );

  const parsed = parsePacs008Xml(xml);
  assert.equal(parsed.debtor.agentBicOrIfsc, "BNKA0001001");
  assert.equal(parsed.creditor.agentBicOrIfsc, "DEUTDEFF");

  const report = serializePacs002Xml(
    buildPacs002StatusReport({
      msgId: "MSG-STS-1",
      originalMsgId: msg.msgId,
      originalEndToEndId: msg.endToEndId,
      originalTxId: msg.txId,
      iso8583ResponseCode: "68",
    })
  );
  assert.match(
    report,
    /<OrgnlMsgId>MSG-AGENTS-1<\/OrgnlMsgId><OrgnlMsgNmId>pacs.008.001.08<\/OrgnlMsgNmId>/
  );
});

test("ISO 20022 status reasons use ISO external codes only", () => {
  const external = new Set(["AM04", "AC01", "MS03", "AB05", "AB07", "NARR"]);
  for (const code of ["51", "14", "55", "68", "91", "99"]) {
    const { reasonCode } = mapIso8583ToIso20022Status(code);
    assert.ok(reasonCode && external.has(reasonCode), `${code} -> ${reasonCode}`);
  }
});
