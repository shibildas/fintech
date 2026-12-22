import { escapeXml, extractXmlTag, unescapeXml } from "./iso20022-xml.ts";
/**
 * ISO 20022 Message Mapper (`pacs.008.001.08` & `pacs.002.001.10`) — Issue #66
 *
 * Bridges internal ISO 8583 / UPI switch payment messages with global ISO 20022 XML/JSON
 * standards used across RBI RTGS/NEFT, FedNow, SEPA Instant, and SWIFT CBPR+.
 * Enforces exact integer minor-unit (paise/cents) string formatting with zero floating-point math.
 */

export type Iso20022TxStatus = "ACSC" | "RJCT" | "PDNG";

export interface Pacs008Party {
  name: string;
  accountId: string; // VPA, Account Number, or IBAN
  agentBicOrIfsc: string; // IFSC (India) or BIC (SWIFT/SEPA)
}

export interface Pacs008CreditTransfer {
  messageType: "pacs.008.001.08";
  msgId: string;
  creDtTm: string;
  nbOfTxs: 1;
  endToEndId: string;
  txId: string; // Switch RRN / UETR
  currency: string;
  amountPaise: number;
  amountDecimal: string;
  chrgBr: "SLEV" | "SHAR" | "DEBT" | "CRED";
  debtor: Pacs008Party;
  creditor: Pacs008Party;
  remittanceInfo?: string;
}

export interface Pacs002StatusReport {
  messageType: "pacs.002.001.10";
  msgId: string;
  creDtTm: string;
  originalMsgId: string;
  originalEndToEndId: string;
  originalTxId: string;
  txSts: Iso20022TxStatus;
  iso8583ResponseCode: string;
  reasonCode?: string;
  additionalInfo?: string;
}

const ISO8583_TO_ISO20022_STATUS: Record<
  string,
  { txSts: Iso20022TxStatus; reasonCode?: string; info: string }
> = {
  "00": { txSts: "ACSC", info: "AcceptedSettlementCompleted" },
  "51": { txSts: "RJCT", reasonCode: "AM04", info: "InsufficientFunds" },
  "14": { txSts: "RJCT", reasonCode: "AC01", info: "IncorrectAccountNumberOrVpa" },
  "55": { txSts: "RJCT", reasonCode: "MS03", info: "InvalidPinOrAuthenticationFailed" },
  "68": { txSts: "PDNG", reasonCode: "AB05", info: "ResponseReceivedTooLateTimeout" },
  "91": { txSts: "RJCT", reasonCode: "AB07", info: "IssuerOrSwitchInoperative" },
};

/**
 * Formats integer minor units (paise/cents) into an exact 2-decimal ISO 20022 string without floats.
 */
export function paiseToIso20022Amount(paise: number): string {
  if (!Number.isInteger(paise) || paise <= 0) {
    throw new Error(`ISO 20022 amount must be a positive integer in minor units (got ${paise})`);
  }
  const major = Math.floor(paise / 100);
  const minor = String(paise % 100).padStart(2, "0");
  return `${major}.${minor}`;
}

/**
 * Parses an ISO 20022 decimal string (up to 2 decimal places) back into exact integer paise.
 */
export function iso20022AmountToPaise(amountStr: string): number {
  const trimmed = amountStr.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    throw new Error(`Invalid ISO 20022 decimal amount "${amountStr}"`);
  }
  const [majorStr, minorRaw = ""] = trimmed.split(".");
  const minorPadded = minorRaw.padEnd(2, "0");
  const paise = Number(majorStr) * 100 + Number(minorPadded);
  if (!Number.isSafeInteger(paise) || paise <= 0) {
    throw new Error(`ISO 20022 amount out of safe positive integer range: "${amountStr}"`);
  }
  return paise;
}

/**
 * Maps an ISO 8583 response code (`00`, `51`, `14`, `55`, `68`, `91`) to ISO 20022 `pacs.002` status.
 */
export function mapIso8583ToIso20022Status(responseCode: string): {
  txSts: Iso20022TxStatus;
  reasonCode?: string;
  info: string;
} {
  return (
    ISO8583_TO_ISO20022_STATUS[responseCode] ?? {
      txSts: "RJCT",
      reasonCode: "NARR",
      info: `UnmappedIso8583Code:${responseCode}`,
    }
  );
}

/**
 * Builds a canonical ISO 20022 `pacs.008.001.08` credit transfer from internal payment fields.
 */
export function buildPacs008FromPayment(params: {
  msgId: string;
  endToEndId: string;
  txId: string;
  amountPaise: number;
  currency?: string;
  debtor: Pacs008Party;
  creditor: Pacs008Party;
  remittanceInfo?: string;
  createdAtIso?: string;
}): Pacs008CreditTransfer {
  return {
    messageType: "pacs.008.001.08",
    msgId: params.msgId,
    creDtTm: params.createdAtIso ?? new Date().toISOString(),
    nbOfTxs: 1,
    endToEndId: params.endToEndId,
    txId: params.txId,
    currency: (params.currency ?? "INR").toUpperCase(),
    amountPaise: params.amountPaise,
    amountDecimal: paiseToIso20022Amount(params.amountPaise),
    chrgBr: "SLEV",
    debtor: params.debtor,
    creditor: params.creditor,
    remittanceInfo: params.remittanceInfo,
  };
}

const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/**
 * Renders an agent's `FinInstnId`: an Indian IFSC goes in `ClrSysMmbId` under clearing system
 * `INFSC`; anything else is treated as a SWIFT BIC in `BICFI`.
 */
function agentXml(bicOrIfsc: string): string {
  const id = bicOrIfsc.trim().toUpperCase();
  if (IFSC_PATTERN.test(id)) {
    return `<FinInstnId><ClrSysMmbId><ClrSysId><Cd>INFSC</Cd></ClrSysId><MmbId>${escapeXml(id)}</MmbId></ClrSysMmbId></FinInstnId>`;
  }
  return `<FinInstnId><BICFI>${escapeXml(id)}</BICFI></FinInstnId>`;
}

/**
 * Reads an agent's IFSC (`ClrSysMmbId/MmbId`) or BIC (`BICFI`) back from its XML block.
 */
function parseAgent(agentBlock: string): string {
  return agentBlock.includes("<MmbId>")
    ? extractXmlTag(agentBlock, "MmbId")
    : extractXmlTag(agentBlock, "BICFI");
}

/**
 * Serializes a `Pacs008CreditTransfer` into an ISO 20022 XML document.
 */
export function serializePacs008Xml(msg: Pacs008CreditTransfer): string {
  const rmtInf = msg.remittanceInfo
    ? `\n      <RmtInf><Ustrd>${escapeXml(msg.remittanceInfo)}</Ustrd></RmtInf>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08">
  <FIToFICstmrCdtTrf>
    <GrpHdr>
      <MsgId>${escapeXml(msg.msgId)}</MsgId>
      <CreDtTm>${escapeXml(msg.creDtTm)}</CreDtTm>
      <NbOfTxs>${msg.nbOfTxs}</NbOfTxs>
      <SttlmInf><SttlmMtd>CLRG</SttlmMtd></SttlmInf>
    </GrpHdr>
    <CdtTrfTxInf>
      <PmtId>
        <EndToEndId>${escapeXml(msg.endToEndId)}</EndToEndId>
        <TxId>${escapeXml(msg.txId)}</TxId>
      </PmtId>
      <IntrBkSttlmAmt Ccy="${escapeXml(msg.currency)}">${msg.amountDecimal}</IntrBkSttlmAmt>
      <ChrgBr>${msg.chrgBr}</ChrgBr>
      <Dbtr><Nm>${escapeXml(msg.debtor.name)}</Nm></Dbtr>
      <DbtrAcct><Id><Othr><Id>${escapeXml(msg.debtor.accountId)}</Id></Othr></Id></DbtrAcct>
      <DbtrAgt>${agentXml(msg.debtor.agentBicOrIfsc)}</DbtrAgt>
      <CdtrAgt>${agentXml(msg.creditor.agentBicOrIfsc)}</CdtrAgt>
      <Cdtr><Nm>${escapeXml(msg.creditor.name)}</Nm></Cdtr>
      <CdtrAcct><Id><Othr><Id>${escapeXml(msg.creditor.accountId)}</Id></Othr></Id></CdtrAcct>${rmtInf}
    </CdtTrfTxInf>
  </FIToFICstmrCdtTrf>
</Document>`;
}

/**
 * Parses an ISO 20022 `pacs.008.001.08` XML document back into a typed `Pacs008CreditTransfer`.
 */
export function parsePacs008Xml(xml: string): Pacs008CreditTransfer {
  const ccyMatch = xml.match(/<IntrBkSttlmAmt\s+Ccy="([^"]+)">([^<]+)<\/IntrBkSttlmAmt>/);
  if (!ccyMatch) {
    throw new Error("Missing required ISO 20022 <IntrBkSttlmAmt Ccy=...> element");
  }
  const currency = unescapeXml(ccyMatch[1].trim());
  const amountDecimal = unescapeXml(ccyMatch[2].trim());
  const amountPaise = iso20022AmountToPaise(amountDecimal);

  const dbtrBlock = extractXmlTag(xml, "Dbtr");
  const dbtrAcctBlock = extractXmlTag(xml, "DbtrAcct");
  const dbtrAgtBlock = extractXmlTag(xml, "DbtrAgt");
  const cdtrBlock = extractXmlTag(xml, "Cdtr");
  const cdtrAcctBlock = extractXmlTag(xml, "CdtrAcct");
  const cdtrAgtBlock = extractXmlTag(xml, "CdtrAgt");
  const rmtMatch = xml.match(/<Ustrd>([\s\S]*?)<\/Ustrd>/);

  return {
    messageType: "pacs.008.001.08",
    msgId: extractXmlTag(xml, "MsgId"),
    creDtTm: extractXmlTag(xml, "CreDtTm"),
    nbOfTxs: 1,
    endToEndId: extractXmlTag(xml, "EndToEndId"),
    txId: extractXmlTag(xml, "TxId"),
    currency,
    amountPaise,
    amountDecimal: paiseToIso20022Amount(amountPaise),
    chrgBr: extractXmlTag(xml, "ChrgBr") as Pacs008CreditTransfer["chrgBr"],
    debtor: {
      name: extractXmlTag(dbtrBlock, "Nm"),
      accountId: extractXmlTag(dbtrAcctBlock, "Id")
        .replace(/<\/?Othr>|<\/?Id>/g, "")
        .trim(),
      agentBicOrIfsc: parseAgent(dbtrAgtBlock),
    },
    creditor: {
      name: extractXmlTag(cdtrBlock, "Nm"),
      accountId: extractXmlTag(cdtrAcctBlock, "Id")
        .replace(/<\/?Othr>|<\/?Id>/g, "")
        .trim(),
      agentBicOrIfsc: parseAgent(cdtrAgtBlock),
    },
    remittanceInfo: rmtMatch ? unescapeXml(rmtMatch[1].trim()) : undefined,
  };
}

/**
 * Builds and serializes an ISO 20022 `pacs.002.001.10` payment status report from an ISO 8583 code.
 */
export function buildPacs002StatusReport(params: {
  msgId: string;
  originalMsgId: string;
  originalEndToEndId: string;
  originalTxId: string;
  iso8583ResponseCode: string;
  createdAtIso?: string;
}): Pacs002StatusReport {
  const mapped = mapIso8583ToIso20022Status(params.iso8583ResponseCode);
  return {
    messageType: "pacs.002.001.10",
    msgId: params.msgId,
    creDtTm: params.createdAtIso ?? new Date().toISOString(),
    originalMsgId: params.originalMsgId,
    originalEndToEndId: params.originalEndToEndId,
    originalTxId: params.originalTxId,
    txSts: mapped.txSts,
    iso8583ResponseCode: params.iso8583ResponseCode,
    reasonCode: mapped.reasonCode,
    additionalInfo: mapped.info,
  };
}

export function serializePacs002Xml(report: Pacs002StatusReport): string {
  const rsnBlock = report.reasonCode
    ? `\n      <StsRsnInf><Rsn><Cd>${escapeXml(report.reasonCode)}</Cd></Rsn><AddtlInf>${escapeXml(report.additionalInfo ?? "")}</AddtlInf></StsRsnInf>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.002.001.10">
  <FIToFIPmtStsRpt>
    <GrpHdr>
      <MsgId>${escapeXml(report.msgId)}</MsgId>
      <CreDtTm>${escapeXml(report.creDtTm)}</CreDtTm>
    </GrpHdr>
    <TxInfAndSts>
      <OrgnlGrpInf><OrgnlMsgId>${escapeXml(report.originalMsgId)}</OrgnlMsgId><OrgnlMsgNmId>pacs.008.001.08</OrgnlMsgNmId></OrgnlGrpInf>
      <OrgnlEndToEndId>${escapeXml(report.originalEndToEndId)}</OrgnlEndToEndId>
      <OrgnlTxId>${escapeXml(report.originalTxId)}</OrgnlTxId>
      <TxSts>${report.txSts}</TxSts>${rsnBlock}
    </TxInfAndSts>
  </FIToFIPmtStsRpt>
</Document>`;
}
