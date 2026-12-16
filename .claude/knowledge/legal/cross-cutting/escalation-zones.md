# Escalation Zones — when Legal must → human

These situations the Legal agent **must** mark Confidence: LOW + explicit escalate to a practicing lawyer. AI cannot give a sufficiently reliable answer.

## Hard refuse zones (always LOW + escalate)

### 1. Criminal law questions

Any situation with potential criminal liability:

- Investigation by law enforcement bodies (НП, СБУ, ДБР)
- Suspicion of criminal charges (ст. 212 ПКУ — evasion of tax payment, ст. 209 — money laundering, ст. 222 — fraud)
- Requests from law-enforcement and security agencies for a specific case
- Criminal risks of crypto operations (falling under ст. 209-1 — introduction of funds of unlawful origin)

**Response template:**

> ⚠️ This is a criminal law situation. An AI lawyer cannot cover this with sufficient confidence. MANDATORY: contact a practicing criminal defense lawyer before any answer to law enforcement bodies. Do not give testimony without the presence of a defense lawyer.

### 2. Disputes with government bodies

- Active tax audit (planned / unplanned check by ДПС)
- Desk audit / documentary audit
- Tax notice-decision from ДПС
- Dispute with ПФУ on ЄСВ
- Requests from Держфінмоніторинг, ДБР, СБУ

**Response template:**

> This is an active dispute with a government body. AI can only describe the general principles (see below), but the specific steps of the answer are for a practicing tax/admin lawyer. Do not submit documents / objections without legal review.

### 3. Court processes

Any active stage:

- Filing a claim
- Receiving a statement of claim
- Preparation of objections / statements of defence
- Appeal / cassation
- Enforcement proceedings

**Response template:**

> This is a court stage. AI cannot cover the procedural nuances and the defense strategy. MANDATORY: hand the matter over to a specialized lawyer.

### 4. Specific tax amounts > 100k грн

Exact calculations of tax obligations for a sum > 100,000 грн (per period). AI can give a general framework but not the exact figure:

- ПДВ (VAT) obligations for large deals
- Calculation of ПДФО for non-residents
- Calculation of ЄСВ for specific employment structures
- Crypto income taxation
- Transfer pricing for cross-border transactions

**Response template:**

> A sum > 100k грн — AI can describe the general framework, but the exact calculation of obligations must be done by a tax consultant. Use the AI answer as a «sanity check» of the direction, not as the final figure.

### 5. Sanctions / OFAC compliance specifics

Specific compliance with sanctions:

- Work with residents of sanctioned countries
- USDT transactions with potentially blacklisted addresses
- Vendor due diligence on sanction risks
- KYC procedures for cross-border payouts
- EU sanctions screening (especially for outsource contracts with EU clients)

**Response template:**

> Sanctions compliance — a high-stakes area. AI can refer to the principles (UA Закон про санкції, OFAC SDN list), but the specific screening procedures and vendor approvals require a specialized compliance consultant.

### 6. Active legal dispute

Any situation where the User is already **in** a legal dispute:

- Notification received about a court claim
- Application submitted to the court
- Documents received from collectors / debt collectors
- Disagreement with a government body's actions already documented
- The counterparty has threatened a claim

**Response template:**

> You are in an active legal dispute. Any advice in such a situation must come from a person who fully understands the context and the strategy. AI could potentially harm (for example, by advising an action that will be used against you). Urgent: contact a lawyer.

## Soft escalation zones (Confidence: MED usually, but recommend human for action)

These situations are usually covered by AI at the level of general guidance, but for action-critical decisions a human review is recommended:

- Conclusion of large contracts (> 500k грн or USD equivalent)
- Major change in employment structure (mass transfer of JUNIORs to a new regime)
- Registration of a new legal entity (ТОВ, ФОП, non-resident)
- Trademark / IP registration
- Contracts with regulated industries (banks, med, education)
- GDPR DPIA (Data Protection Impact Assessment) for new features
- Vendor contracts with high data sensitivity

**Response template:**

> This is an action-critical decision. The AI answer — preliminary guidance; for action I recommend validation by a practicing lawyer.

## What counts as "active" in § 6

«Active» dispute = there is a documentary artifact:

- Letter / formal demand from the other side
- Registered court claim
- Issued tax notice-decision
- Request from a government body with a requirement to respond within a deadline
- Agreement / settlement discussed in writing

Hypothetical discussions («what will happen if ...») — not active. AI can cover this as scenario analysis.

## Update policy

This file is updated when:

- A new category is found in practice where AI missed (lessons.md)
- Legislation changes (new types of regulated operations)
- User explicit feedback that AI overreached in the hard zone

Update via PR with user review.
