# Build guide: Mortgage Loan File Review

How this pack is put together, how its numbers are defined, and how to adapt it to your own loan files with Cortex Code (CoCo). To install and run it, see the [README](README.md). The synthetic data and its planted stories are described in [data/README.md](data/README.md).

## Outcome and users

Loan processors and QC reviewers spend much of each file reading documents and retyping numbers. This pack reads every borrower document as it arrives, checks it against the application under the lender's own credit policy, and opens a condition for every failure, so people spend their time on the files that need judgment.

| User | Screen | Decision they make in the app |
|---|---|---|
| Loan processor | Pipeline, Loan file | Which files to work today, and whether to clear a condition, request a document from the borrower, or escalate |
| Underwriter | Loan file | Whether an escalated mismatch is acceptable, with the source document one click away |
| QC reviewer | QC sampling | Which loans to sample before closing, and which finding types are trending |
| Anyone on a file | Ask the file | Answers about one loan's documents, with citations |

## Architecture

```mermaid
flowchart LR
  subgraph src [Source data]
    repo[Synthetic CSVs and PDFs in this repo]
  end
  subgraph sf [Snowflake: LOAN_REVIEW_DEMO.LOANS]
    git[Git repository LOAN_REPO] --> ref[LOANS, DOCUMENTS, CONDITIONS, QC_FINDINGS]
    git --> stage[Stage LOAN_DOCS with directory table]
    stage --> stream[LOAN_DOCS_STREAM]
    stream --> task[PROCESS_DOCS_TASK]
    task --> proc[PROCESS_NEW_DOCUMENTS]
    proc --> parsed[DOC_PARSED: AI_PARSE_DOCUMENT and AI_CLASSIFY]
    parsed --> fields[DOC_FIELDS: AI_EXTRACT]
    fields --> facts[LOAN_FACTS and LOAN_DEPOSITS]
    policy[CREDIT_POLICY] --> checks[LOAN_CHECKS]
    facts --> checks
    checks --> cond[Rule conditions in CONDITIONS]
    checks --> qc[QC_REVIEWS: AI_COMPLETE narrative]
    parsed --> chunks[LOAN_FILE_CHUNKS]
    chunks --> search[LOAN_FILE_SEARCH Cortex Search]
  end
  subgraph appLayer [App]
    data[lib/loan-data.ts] --> mock[Sample: lib/mock JSON]
    data --> live[Live: app/api/data via lib/live-data.ts]
  end
  repo --> git
  live --> checks
  live --> search
  live --> proc
```

| Snowflake capability | Where it's used |
|---|---|
| Git repository and stage | Loads the CSVs and PDFs from this public repo; `LOAN_DOCS` has a directory table |
| Stream and task | `LOAN_DOCS_STREAM` queues new files; `PROCESS_DOCS_TASK` runs every 5 minutes only when the stream has data |
| `AI_PARSE_DOCUMENT` | OCR and layout for each PDF |
| `AI_CLASSIFY` | Names the document type |
| `AI_EXTRACT` | Fields per type from `EXTRACTION_SCHEMAS`, with a confidence score per field; a table schema for bank statement deposits |
| SQL views | `LOAN_FACTS`, `LOAN_CHECKS`, and `LOAN_CHECKLIST` compare the application with the documents |
| `AI_COMPLETE` | QC narrative per loan and borrower request drafts |
| Cortex Search | `LOAN_FILE_SEARCH` over parsed documents and conditions, filtered to one loan |

**Rules live in a table, not in code.** `LOAN_CHECKS` reads its tolerances from `CREDIT_POLICY`: income may exceed the verified figure by 5%, a non-payroll deposit over 50% of verified monthly income needs an explanation, the appraisal may be at most 120 days old at closing, appraised value may fall at most 5% below the estimate, and the loan amount must match within $1. Employer, borrower name, and property address use first-word and edit-distance matches. Each check returns Pass, Fail, or Pending when the document hasn't arrived. Change a threshold and the next pipeline run opens or withdraws conditions.

**How income is verified.** Verified monthly income is the latest pay stub's gross pay × pay periods per year (26 biweekly, 24 semi-monthly, 52 weekly, otherwise 12) ÷ 12. The W-2 is shown for context and isn't used in the rule. Payroll deposits are recognized by `PAYROLL` or `DIR DEP` in the description.

**People make every decision.** Conditions are cleared, requested, or escalated by a person; each action is recorded in `APP.LOAN_ACTIONS`. Drafts are never sent. The procedure retries documents whose type or fields came back empty, and withdraws an open rule condition once its check passes.

**Classification is measured, not assumed.** `DOCUMENTS.labeled_doc_type` holds the generator's label. The pipeline never reads it; it is used only to score `AI_CLASSIFY`.

**One role.** The app connects as `LOAN_REVIEW_DEMO_ROLE`, which owns every object. There is no row-level separation between processors in this pack; that is part of the governance phase below.

## KPIs

| KPI | Definition | Formula | Source | Screen | On the synthetic data |
|---|---|---|---|---|---|
| Active loans | Loans not yet closed | Count of loans where `stage <> 'Closed'` | `LOANS` | Pipeline | 54 of 60 |
| Open conditions | Conditions not cleared, on active loans | `COUNT_IF(status <> 'Cleared')` per loan, summed | `CONDITIONS` | Pipeline | — |
| Average days to close | Mean days from the business date to target closing, active loans | `AVG(DATEDIFF('day', as_of_date, target_close_date))` | `LOANS`, `CONFIG` | Pipeline | — |
| Document type accuracy | Share of parsed documents whose AI type matches the label | `COUNT_IF(p.doc_type = d.labeled_doc_type) / NULLIF(COUNT(*), 0)` | `DOC_PARSED`, `DOCUMENTS` | Pipeline | 100% in Sample mode |
| Ready to clear | Conditional-approval loans with no failed or pending checks and no open conditions | `stage = 'Conditional approval' AND no Fail AND no Pending AND open = 0` | `LOAN_CHECKS`, `CONDITIONS` | Pipeline | LN-260104 (story 4) |
| Income check | Application income vs income verified from the latest pay stub | Fail when `app_income > verified_income × (1 + 0.05)` | `LOAN_CHECKS` | Loan file | LN-260101: $9,440 stated vs $8,000.01 verified (story 1) |
| Large deposit check | Largest non-payroll deposit vs verified monthly income | Fail when `largest_other_deposit > verified_income × 0.50` | `LOAN_CHECKS`, `LOAN_DEPOSITS` | Loan file | LN-260102: $18,500 deposit (story 2) |
| Appraisal age at closing | Days from appraisal effective date to closing | Fail when `DATEDIFF('day', appraisal_date, COALESCE(cd_close, target_close_date)) > 120` | `LOAN_CHECKS` | Loan file | LN-260103: 168 days (story 3) |
| QC finding rate | Post-closing reviews with a finding, by month | `COUNT_IF(finding_type <> 'No finding') / COUNT(*)` | `QC_FINDINGS` | QC sampling | — |

Dashes mean the value isn't a planted story; read it in the app. On this data set the three story failures are the only failed checks, as [data/README.md](data/README.md) explains.

## Build it with CoCo

Open the cloned repository in Cortex Code and work through these phases. Each ends with a check.

1. **Understand the pack.** "Walk me through this repo: the pipeline in `sql/setup.sql` from stage to `LOAN_CHECKS`, how `EXTRACTION_SCHEMAS` and `CREDIT_POLICY` are used, and how the app reads data in Sample and Live mode."
   Done when you can trace one failed check back to the extracted field and source document.
2. **Deploy it as-is.** Follow the README's Live mode steps, then: "Show me classification accuracy, every check result, and the four planted stories."
   Done when the KPI table above matches what you see in Live mode.
3. **Map your data.** "Using the Map your data table in BUILD-GUIDE.md, map my loan origination tables to `LOANS` and `CONDITIONS` as views, and point a stage at 10 of my own documents. Don't change any source objects."
   Done when your 10 documents parse, classify, and extract with the fields you expect.
4. **Adapt the documents, rules, and KPIs.** "Add my document types and fields to `EXTRACTION_SCHEMAS`, set `CREDIT_POLICY` to my tolerances, and show the loans whose checks change before and after."
   Done when the checks and the KPI table match your credit policy.
5. **Tighten governance.** "Split processor, underwriter, and QC roles, add row access so processors see only their loans, and mask borrower PII outside the loan file."
   Done when each role sees only what your policy allows.
6. **Validate.** Run the checks below before anyone relies on it.

## Map your data

| Pack table.column | Meaning | Your source | Notes |
|---|---|---|---|
| `LOANS.loan_id`, `borrower_name`, `property_address` | Loan and subject property | | Name and address are matched against documents |
| `LOANS.stated_monthly_income`, `stated_employer` | Borrower-stated facts | | Kept for reference; checks use the values extracted from the application |
| `LOANS.loan_amount`, `estimated_value` | Amount and estimated value | | Loan amount and value checks |
| `LOANS.stage`, `target_close_date`, `processor` | Workflow state | | Drives the checklist, days to close, and workload |
| `DOCUMENTS.doc_id`, `loan_id`, `file_name`, `received_at` | Intake manifest | | Links each file on the stage to a loan |
| `DOCUMENTS.labeled_doc_type` | Known document type, if you have one | | Used only to measure `AI_CLASSIFY` |
| `CONDITIONS.condition_id`, `category`, `status`, `source` | Underwriting conditions | | The pipeline adds rule conditions |
| `QC_FINDINGS.review_month`, `finding_type`, `severity` | Post-closing QC results | | Finding trend on QC sampling |
| `CREDIT_POLICY.rule_id`, `threshold` | Your tolerances | | Read by every rule in `LOAN_CHECKS` |

## Validate

- **Reconcile.** Run 20 recently closed files through the pack and compare its verified income, condition list, and appraisal dates with what your processors and underwriters recorded.
- **Check extraction.** Review fields with low `AI_EXTRACT` confidence, and measure `AI_CLASSIFY` against known types, before trusting any check that depends on them.
- **Check the guardrails.** As each role, try to open another processor's loan and read borrower PII. Each should fail or come back masked once phase 5 is done.
- **Review the limitations.** Read the README's Known limitations, especially single-borrower salaried income, and decide which ones matter for your rollout.
