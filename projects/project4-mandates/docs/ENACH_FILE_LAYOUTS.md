# Project 4 — e-NACH Presentment & Response CSV File Layouts

This document specifies the deterministic CSV file layouts exchanged between `@fintech/project4-mandates` (`EnachPresentmentEngine`) and the Bank Mandate Batch Simulator (`POST /nach/present` -> `GET /nach/response/{batchId}`).

## 1. Outgoing Presentment File (`presentment_<bankId>_<businessDate>_<batchId>.csv`)

| Record Type | Columns | Description |
| :--- | :--- | :--- |
| **Header (`HDR`)** | `HDR,batch_id,bank_id,business_date,generated_at_iso` | Identifies the target bank, clearing date, and batch ID |
| **Column Row** | `execution_key,umrn,subscription_id,cycle_number,amount_paise,due_date` | CSV header for detail rows |
| **Detail Row** | `<execution_key>,<umrn>,<sub_id>,<cycle>,<paise>,<yyyy-mm-dd>` | One row per due e-NACH cycle (integer `paise`, never floats) |
| **Trailer (`TRL`)** | `TRL,record_count,total_amount_paise,sha256_body_hex` | Integrity count, exact paise sum, and SHA-256 hash of all detail rows |

## 2. Incoming Bank Response File (`response_<bankId>_<businessDate>_<batchId>.csv`)

| Column | Example | Notes |
| :--- | :--- | :--- |
| `execution_key` | `sub_001:cycle:3` | Matches the presented cycle deterministically |
| `umrn` | `UMRN202611260001` | Unique Mandate Reference Number |
| `amount_paise` | `49900` | Integer paise |
| `outcome` | `SUCCESS` \| `FAILED_SOFT` \| `FAILED_HARD` | Bank clearing result |
| `return_code` | `00`, `51`, `78`, `14` | `00` Approved, `51` Insufficient Funds (soft), `78` Account Closed (hard), `14` Mandate Not Found (hard) |

## 3. Missing-Record Exception Rule
Any `execution_key` present in the outgoing presentment file but **omitted** from the bank's T+1 response file is detected in $O(N + M)$ by `diffPresentedVsRespondedKeys()` and raised as a `MISSING_FROM_BANK_RESPONSE` operational exception—**never assumed succeeded or failed**.
