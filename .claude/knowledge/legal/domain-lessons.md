# Legal — Domain Knowledge (distilled)

Domain conclusions from consultations (ФОП / taxes / Дія Сіті / CFC / banking / contract risks).
Extracted from `.claude/agents/memory/legal/lessons.md` (2026-06-29) — this is a **reference**, not process lessons.
Full consultations — `.claude/knowledge/legal-consultations/`.

---

## ФОП / Дія Сіті / taxes

2026-05-31 #ua-fop #tax ПнВК 9% (resident of Дія Сіті) beats ЕН-5% even at small turnovers with IT-margins 25-35% — 5% of turnover > 9% of profit in typical outsource structures. Break-even ЕН vs ПнВК = only at a margin ≥40-50% (unrealistic for outsource).
2026-05-31 #ua-fop #tax Startup-resident of Дія Сіті gets 24 months of a preferential period without 9 specialists and €1200/month — a critical bridge for tech founders' launch. Pitfall: ТОВ older than 24 months cannot be submitted as a startup, only as a full resident immediately. Submit before active operations.
2026-05-31 #it-contract Main legal risk of the transition to ТОВ-Дія Сіті — reclassification of gig contracts into labor relations. Template from the internet = +18% ПДФО + penalties for 3 years. A specialized IT lawyer (₴15-30k per transaction) is mandatory — spending here = potential loss ₴1.5M/year.
2026-05-31 #ua-fop Multi-issuer scheme (cash/crypto on entity ≠ main company) = pattern of tax evasion, ст. 212 ККУ at the threshold of ₴4.99M (easily exceeded). Hard refuse zone. Never recommend; on a user assumption — explicitly refuse + escalate to a criminal defense lawyer.
2026-05-31 #ua-fop Cash channel in IT-outsource is practically impossible legally: NBU limit ₴10k/day B2B (Постанова № 148) + prohibition of FX-cash with non-residents (Постанова НБУ № 5 of 24.02.2022). User wants cash → categorically rule out at the project level, do not optimize.
2026-05-31 #ua-fop ФОП-3 + USDT in the contract for IT-outsource scale (₴20-30M/year) = structurally impossible through 3 blockers: (1) ДПС ban on crypto under ЄП (barter → exclusion + 15% penalty), (2) tax limit ₴10.09M for 2026 (1167 МЗП), (3) banking caps ₴3M/₴1M/month per Меморандум 14.05.2026. Bridge ФОП→ТОВ — only under ALL: NULL USDT, < ₴3M/month, no commingling, ≤ 6 months. A better alternative — ТОВ-Дія Сіті startup-resident immediately.
2026-05-31 #ua-fop Memorandum of NБУ+АБУ+29 banks of 14.05.2026 — banking caps for ФОП-3: ₴3M/month from 14.08.2026 → ₴1M/month from 14.11.2026. Cap **independent of ПКУ limits and crypto-regulation** — banks simply will not process it. For scale > ₴10M/year ФОП breaks on both the tax side and the banking side.
2026-05-31 #ua-fop Mandatory audit of the Дія Сіті report (₴30-80k/year, by 1 June of year+1, [form 743](https://blank.dtkt.ua/blank/743)) — hidden cost. Non-submission = exclusion from registry + retroactive recalculation. Include in monthly accruals (₴3-7k/month) from the start.
2026-05-31 #ua-fop Effective tax burden of ТОВ-Дія Сіті + WhiteBIT + Wise ~12-16% with 30% dividend / 70% reinvest; ~8-10% with aggressive reinvest; ~28-30% with 100% distribution (near-paritet of the ТОВ total). Дія Сіті wins via 0%-on-reinvest, not via nominal rates — for **scaling**, not cash-out.

## CFC / offshore / banking

2026-05-31 #ua-fop #tax CFC (ст. 39² ПКУ): offshore does NOT mean «not paying in Ukraine». Exemption with UA ПДФО 18%+1.5% only if (a) there is a treaty Ukraine↔jurisdiction AND (b) the effective rate ≥13% OR passive income ≤50%. IT-outsource active income test PASS, but documentation is needed. Without the exemption — the controller pays 19.5% ПДФО on all undistributed КІК profit. Tax-avoidance through offshore = a myth.
2026-05-31 #ua-fop Cyprus 12.5% FAILS the UA CFC 13% effective-rate test; UAE 0%/9% also FAIL. The active income exemption — the only path (>50% IT services revenue + documentation). Do not carry Cyprus as «tax savings» for a UA-resident UBO.
2026-05-31 #personal-data Banking 2025-2026 for UA citizens — bottleneck: Estonia LHV face-to-face, Cyprus Eurobank 6-10 weeks DD, HK closed, Revolut closed UA in December 2025. Real: UAE Emirates NBD/Mashreq via IFZA, Georgia TBC, Delaware LLC via Mercury/Wise. Verify banking BEFORE registration.
2026-05-31 #tax Substance requirements from 2025 are stricter (UAE MD 229/230, Cyprus IP Box DD, Estonia audits). Sham office/no employees = loss of benefits + sham accusation. Every tax-advantage jurisdiction requires real office/employees/decision-making locally.
2026-05-31 #tax Transfer Pricing is mandatory for hybrid UA Diia City + offshore. Diia City does NOT exempt from TP (ДПС 2025). 75% revenue criterion from 01.01.2025 makes prima facie related parties. TP documentation from the start — ₴30-50k/year.
2026-05-31 #ua-fop WhiteBIT Business KYB for UA ТОВ — official 5 days, realistic 3-5 weeks. Wise Business for UA — success rate variable (30-40% rejection); Phase A personal Wise founder → Phase B Wise Business after 3-6 months; backup via UA bank USD subaccount.

## USDT / AML

2026-05-31 #usdt #aml Закон 2074-IX «Про віртуальні активи» adopted (17.02.2022) but NOT introduced — waiting for ПКУ changes (10225-d, first reading 03.09.2025, plan 01.01.2026). Production crypto channel now = legal vacuum + risk of ДПС adjustment. Crypto features = feature_flag false until the actual activation of 10225-d.
2026-05-31 #aml Financial monitoring crypto threshold: 30k грн (~$720)/transaction triggers a screening per Закон 361-IX. For IT-outsource payouts the threshold is exceeded practically always → without KYC = AML risk on every transaction.

## Contract risks (SENIOR template)

2026-05-31 #it-contract #ua-fop Existing SENIOR contract (74-84% commission) has 6 structural risks (recharacterization as labor, GDPR/2297-VI in audit-clauses, unconscionability 84%, missing non-circumvention enforceability, missing failed-placement, banking-cap 14.08.2026) → potential ₴10M+ exposure with 10 SENIORs. As-is — production-impossible without an IT-corporate lawyer.
2026-05-31 #it-contract #personal-data The right to demand ДПС data about a third party's income (п.2.1.6) + bank statements (п.3.2.6) = 3 blockers: ЗУ 2297-VI «спеціальна» consent (blanket invalid), ст.17 ПКУ disclosure limit, GDPR Art.6 lawful basis. Delete, replace with a narrow audit (a payment screenshot as an artifact). «Consent in contract» — UA practice finds unfree.
2026-05-31 #it-contract Prep-pack for an IT-corporate lawyer reduces fees ~50% (₴80-130k savings). 15-item decisions checklist BEFORE the meeting. UA lawyers: Juscutum (IT, ₴80-150k) > EQUITY (budget, ₴60-110k) > Avellum (premium) > Sayenko (overkill < ₴50M).
