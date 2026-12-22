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
