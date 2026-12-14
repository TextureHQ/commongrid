# Joint Action Agencies & Utility Member Relationships — Technical Spec

**Author:** Meridian  
**Status:** Draft for review  
**Date:** 2026-12-14  
**Linear:** CG-381 (extends CG-291)

---

## 1. Problem Statement

Public power utilities — mostly municipal utilities ("munis"), along with public utility districts (PUDs) and some rural cooperatives — form **Joint Action Agencies (JAAs)** and municipal power cooperatives to pool load, finance and own generation and transmission infrastructure, procure wholesale power, hedge market risk, and administer shared demand-response and distributed energy resource (DER) programs.

Examples include **Utah Associated Municipal Power Systems (UAMPS)**, **Energy New England (ENE)**, **American Municipal Power (AMP)**, **MEAG Power**, **WPPI Energy**, **Northern California Power Agency (NCPA)**, **Florida Municipal Power Agency (FMPA)**, and **Massachusetts Municipal Wholesale Electric Company (MMWEC)**.

Structurally, JAAs sit in the same position relative to municipal utilities that **Generation & Transmission cooperatives (G&Ts)** sit in relative to distribution cooperatives. Researchers, developers, policymakers, and grid operators need to trace which agency supplies power to, transmits power for, or administers programs on behalf of a given municipal utility — and conversely, which member utilities make up an agency's operational footprint.

Today, CommonGrid cannot represent JAAs or their member relationships accurately:

1. `UtilitySegment.JOINT_ACTION_AGENCY` is already defined in code, database constraints, map colors, and OpenAPI, yet **0 rows** in `utilities` currently carry that segment.
2. At least **5 active APPA Joint Action Agencies** already exist in `utilities` under the wrong segment because they filed partial retail/industrial sales on EIA-861 (`WPPI Energy`, `Grand River Dam Authority`, `Badger Power Marketing Authority`, and `North Carolina Eastern M P A` are classified as `INVESTOR_OWNED_UTILITY`; `Sam Rayburn Municipal Power Agny` is `POLITICAL_SUBDIVISION`).
3. Utility-to-utility relationships rely on single-valued self-FK columns (`utilities.generation_provider_id` and `utilities.transmission_provider_id`). That schema breaks on multi-supplier and multi-agency memberships — which are common for municipal utilities — and carries no per-edge provenance, relationship semantics, or history.
4. Wholesale agencies have no retail service territory (`service_territory_id` is `null`), so selecting a G&T or JAA in Explore or on `/grid-operators/[slug]` renders no map footprint, and `UtilityDetailPanel.tsx` does not display wholesale provider or member lists.

This spec defines a unified model for **both** Joint Action Agencies and G&T cooperatives: entity classification, a many-to-many `utility_relationships` edge table, derived spatial footprints, verifiable data ingestion, additive API contracts, and UI/map integration.

---

## 2. Current State Audit (`main` @ `4e99292`)

### 2.1 Existing segment and entity counts (`data/utilities.json`)

| Segment | Rows | With `eiaId` | With `serviceTerritoryId` |
|---|---:|---:|---:|
| `MUNICIPAL_UTILITY` | 1,823 | 1,823 | 1,813 |
| `DISTRIBUTION_COOPERATIVE` | 835 | — | — |
| `INVESTOR_OWNED_UTILITY` | 264 | — | — |
| `POLITICAL_SUBDIVISION` | 98 | — | — |
| `GENERATION_AND_TRANSMISSION` | 58 | 0 | 0 |
| `TRANSMISSION_OPERATOR` | 29 | — | — |
| `COMMUNITY_CHOICE_AGGREGATOR` | 26 | — | — |
| `JOINT_ACTION_AGENCY` | 0 | 0 | 0 |
| **Total** | **3,133** | | |

- `UtilitySegment.JOINT_ACTION_AGENCY` (`"Joint Action Agency"`) is already wired into:
  - `types/entities.ts`
  - `drizzle/0022_program_status_enum_drift.sql` (Postgres CHECK constraint)
  - `lib/categorical-colors.ts` (`VIZ(8)` magenta) and `lib/formatting.ts`
  - `components/explorer/ExplorerMap.tsx` and `app/(shell)/grid-operators/[slug]/page.tsx`
  - `public/openapi.json` and `docs/api-integration.md`

### 2.2 Existing relationship columns and their limits

- **`generation_provider_id` & `transmission_provider_id`**: Populated on **653 rows** across **55 unique G&T targets** (639 `DISTRIBUTION_COOPERATIVE`, 4 `POLITICAL_SUBDIVISION`, and 10 `GENERATION_AND_TRANSMISSION` → super-G&T links, such as East River, Corn Belt, Rushmore, Central Montana, Northwest Iowa, Upper Missouri, and Members 1st → **Basin Electric Power Cooperative**, plus KAMO, M&A, and Sho-Me → **Associated Electric Cooperative**).
- Every single populated row has `generationProviderId === transmissionProviderId` (`0` rows differ) because `scripts/sync-notion.ts` took `gtIds[0]` for both columns and silently dropped any second supplier.
- **0** `MUNICIPAL_UTILITY` rows have `generationProviderId`, `transmissionProviderId`, or `parentId` set.
- **`parent_id`**: Populated on **109 rows** across 50 targets, strictly representing IOU corporate holding-company ownership (e.g., `PG&E Corp → Pacific Gas & Electric Company`, `Exelon → Commonwealth Edison`, `Duke Energy → Duke Energy Carolinas`).
- **Member readiness check**: Across a sample of 23 Energy New England municipal light plants (from `ene.org/your-local-utility`), **23/23** already exist in CommonGrid with territories. Across a sample of 28 UAMPS members, **24/28** already match in CommonGrid with territories (the remaining 4 are name-normalization or smaller-town cases).

### 2.3 API and UI gaps affecting both G&Ts and JAAs

- `GET /api/v1/utilities/[slug]` only supports `?include=iso,rto,ba`; it cannot include providers or members.
- `GET /api/v1/utilities` has no filter to list members of an agency or agencies serving a member.
- `components/explorer/panels/UtilityDetailPanel.tsx` loads `useUtilityList({ limit: 500 })` (out of 3,133 rows), renders only `parent`/`successor`/`childUtilities` (not `generationProvider`/`transmissionProvider` or served members), and only highlights `utility.serviceTerritoryId`.
- `components/explorer/ExplorerMap.tsx` contains a `selectedUtilityFilter` checking `["==", ["get", "transmissionProviderId"], selectedUtilityId]`, which never matches because `scripts/prepare-territory-geojson.mjs` does not export `transmissionProviderId` into territory PMTiles.
- `app/(shell)/grid-operators/[slug]/page.tsx` computes `generationMembers` and `transmissionMembers` client-side by scanning `utilities` from `useUtilityList` instead of querying a server endpoint, and shows no map when `serviceTerritoryId` is `null`.

---

## 3. Domain Model & Taxonomy

### 3.1 Entity classification (`utilities.segment`)

JAAs are stored in the existing `utilities` table with `segment = 'JOINT_ACTION_AGENCY'` — no separate `agencies` table. This keeps slugs, full-text search, `/api/v1/utilities/resolve`, power-plant ownership (`power_plants.utility_id`), substation ownership (`substations.owner_utility_id`), program linkage (`programs.organizations`), versioning, and community moderation unified across all utility-like grid organizations.

#### Handling municipal service cooperatives (the Energy New England case)

The American Public Power Association (APPA) directory (`https://www.publicpower.org/joint-action-agency-members`) lists **57** statutory Joint Action Agencies (such as UAMPS, AMP, MMWEC, WPPI Energy, NCPA, FMPA, MEAG Power, and Platte River Power Authority).

**Energy New England (ENE)** does not appear on APPA's JAA list because legally it is a municipal light plant cooperative (an LLC owned by six Massachusetts municipal light departments — Braintree, Concord, Hingham, Reading, Taunton, and Wellesley) rather than a state-chartered public authority like MMWEC. Functionally, however, ENE serves 23+ New England municipal light plants with wholesale power procurement, risk management, and residential rebate / demand-response program administration.

**Options evaluated:**

| Option | Description | Trade-offs |
|---|---|---|
| **A (Recommended)** | Classify both statutory JAAs and multi-muni wholesale/service cooperatives (like ENE) under `UtilitySegment.JOINT_ACTION_AGENCY`, and represent legal/functional differences on the relationship edges (`relationship_type` + `scope`). | Single familiar public-power segment for filters, map colors, and OpenAPI (zero breaking enum changes); captures exact governance role (e.g., ENE's 6 equity owners vs. 23 program/procurement participants) without fragmenting the UI for ~5–10 orgs. |
| **B** | Add a new segment `MUNICIPAL_COOPERATIVE` or `UTILITY_SERVICE_ORG`. | Splits municipal aggregators across two segments; forces users searching for New England muni agencies to select both; requires enum/color/constraint/OpenAPI changes for very few rows. |
| **C** | Classify ENE under `GENERATION_AND_TRANSMISSION`. | Conflates public-power municipal agencies with rural electric cooperative G&Ts (NRECA/RUS structure); breaks co-op vs. public-power analytics. |

**Recommendation:** **Option A.** Use `JOINT_ACTION_AGENCY` as the segment for both statutory JAAs and multi-muni wholesale/service cooperatives, and encode the member-specific governance and service relationship on `utility_relationships`.

### 3.2 Member segment flexibility

While most JAA members are `MUNICIPAL_UTILITY` and most G&T members are `DISTRIBUTION_COOPERATIVE`, the schema must **not** enforce segment restrictions on either side of a relationship:

- **Energy Northwest** (WA) members are predominantly `POLITICAL_SUBDIVISION` (Washington PUDs) plus municipal utilities.
- **UAMPS** (UT/Intermountain West) and **AMP** (OH/Midwest) include `MUNICIPAL_UTILITY`, `POLITICAL_SUBDIVISION` (special service districts), and `DISTRIBUTION_COOPERATIVE` members.
- **Super-G&Ts** (Basin Electric, Associated Electric) have `GENERATION_AND_TRANSMISSION` utilities as direct members (multi-tier DAG).
- **Tribal power authorities** (e.g., Oceti Sakowin Power Authority) group tribal utilities.

---

## 4. Schema Design: `utility_relationships`

This design resolves **CG-291** (G&T ↔ distribution co-op relationships) and **CG-381** (JAA ↔ municipal utility relationships) with a single normalized edge table rather than expanding self-FK columns on `utilities`.

### 4.1 Why an edge table is required

1. **Multi-agency membership is routine for munis:** A Massachusetts MLP can participate in generation projects via **MMWEC** while using **ENE** for wholesale procurement and DER/rebate administration. Northern California munis (e.g., Alameda, Roseville, Silicon Valley Power) simultaneously belong to **NCPA**, **TANC** (transmission), and **M-S-R**. Intermountain munis belong to **UAMPS** while receiving federal preference hydro from **WAPA**.
2. **Multi-tier hierarchies already exist:** 10 G&Ts in CommonGrid today point to Basin Electric or Associated Electric.
3. **Different agencies provide different functions:** Full-requirements supply (WPPI, IMPA, MEAG), project-specific participation (UAMPS, MMWEC, FMPA, NCPA), transmission-only pooling (TANC), and DER/rebate program administration (ENE) cannot be collapsed into a single `generation_provider_id` column.
4. **Per-edge provenance and lifecycle:** Each membership needs its own source citation (`source_id`, `source_url`, `as_of`) and active/historical lifecycle (`effective_from`, `effective_to`, `status`) so member departures (e.g., co-ops exiting a G&T or munis leaving a JAA) are preserved rather than overwritten.

### 4.2 Table definition (`lib/db/schema/utility-relationships.ts`)

```sql
CREATE TABLE utility_relationships (
  id                   TEXT PRIMARY KEY,              -- deterministic natural key, e.g. urel-{sha256_16}
  member_utility_id    TEXT NOT NULL REFERENCES utilities(id) ON DELETE CASCADE,
  provider_utility_id  TEXT NOT NULL REFERENCES utilities(id) ON DELETE CASCADE,
  relationship_type    TEXT NOT NULL,
  scope                TEXT,                          -- optional nuance within relationship_type
  status               TEXT NOT NULL DEFAULT 'active',
  effective_from       DATE,
  effective_to         DATE,
  notes                TEXT,

  -- Provenance & moderation (mirrors core CommonGrid entity tables)
  source_id            TEXT REFERENCES data_sources(id) ON DELETE SET NULL,
  source               TEXT,
  source_url           TEXT,
  as_of                TIMESTAMPTZ,
  match_confidence     DOUBLE PRECISION,              -- NULL = curated/verified; 0..1 = fuzzy/derived
  locked_status        TEXT,
  submitted_by         TEXT,
  reviewed_at          TIMESTAMPTZ,
  reviewed_by          TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at           TIMESTAMPTZ,
  version              INTEGER NOT NULL DEFAULT 1,

  CONSTRAINT utility_relationships_no_self_loop
    CHECK (member_utility_id <> provider_utility_id),
  CONSTRAINT utility_relationships_type_check
    CHECK (relationship_type IN (
      'gt_member',
      'jaa_member',
      'wholesale_power_supplier',
      'transmission_provider',
      'program_administrator',
      'corporate_parent'
    )),
  CONSTRAINT utility_relationships_scope_check
    CHECK (scope IS NULL OR scope IN (
      'all_requirements',
      'partial_requirements',
      'project_participant',
      'service_only',
      'equity_owner'
    )),
  CONSTRAINT utility_relationships_status_check
    CHECK (status IN ('active', 'historical')),
  CONSTRAINT utility_relationships_confidence_check
    CHECK (match_confidence IS NULL OR (match_confidence >= 0 AND match_confidence <= 1))
);

CREATE UNIQUE INDEX uq_utility_relationships_active_edge
  ON utility_relationships (member_utility_id, provider_utility_id, relationship_type)
  WHERE deleted_at IS NULL;

CREATE INDEX idx_urel_member   ON utility_relationships (member_utility_id)   WHERE deleted_at IS NULL;
CREATE INDEX idx_urel_provider ON utility_relationships (provider_utility_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_urel_type     ON utility_relationships (relationship_type)   WHERE deleted_at IS NULL;
CREATE INDEX idx_urel_status   ON utility_relationships (status)              WHERE deleted_at IS NULL;
CREATE INDEX idx_urel_source   ON utility_relationships (source_id);
```

### 4.3 Relationship type semantics

| `relationship_type` | Direction (`member` → `provider`) | Typical `scope` | Examples |
|---|---|---|---|
| `gt_member` | Distribution co-op (or Class A G&T) → G&T co-op | `all_requirements`, `partial_requirements` | La Plata Electric → Tri-State G&T; East River → Basin Electric |
| `jaa_member` | Muni / PUD / co-op → JAA or muni cooperative | `all_requirements`, `project_participant`, `equity_owner` | Bountiful City → UAMPS (`project_participant`); Braintree ELD → ENE (`equity_owner`); Kaukauna Utilities → WPPI Energy (`all_requirements`) |
| `wholesale_power_supplier` | Utility → wholesale supplier / PMA / aggregator | `all_requirements`, `partial_requirements`, `service_only` | Non-owner MLP → ENE (wholesale procurement); Muni → WAPA / BPA |
| `transmission_provider` | Utility → joint transmission agency or G&T | `project_participant`, `service_only` | Silicon Valley Power → TANC; Co-op → G&T transmission |
| `program_administrator` | Utility → agency running shared DR / DER / rebate programs | `service_only` | Belmont MLD → ENE (residential rebates & DR) |
| `corporate_parent` | Operating utility → holding company | `equity_owner` | PG&E → PG&E Corp; ComEd → Exelon (optional mirror of `parent_id`) |

A single `(member, provider)` pair may carry more than one `relationship_type` when appropriate — for example, Braintree Electric Light Department has both `jaa_member` (`scope: 'equity_owner'`) and `program_administrator` edges to Energy New England, whereas Belmont Municipal Light Department has `wholesale_power_supplier` and `program_administrator` edges to ENE without `equity_owner`.

### 4.4 Backwards compatibility with existing self-FK columns

- **Do not drop** `utilities.generation_provider_id`, `utilities.transmission_provider_id`, or `utilities.parent_id`. Existing REST API consumers and `public/openapi.json` depend on them.
- **Migration backfill**: Seed `utility_relationships` from all 653 existing non-null `generation_provider_id` rows as `relationship_type = 'gt_member'` (preserving provenance as legacy NRECA/Notion baseline).
- **Primary-provider rule**: Leave `generation_provider_id` / `transmission_provider_id` populated for G&Ts with an unambiguous single primary provider, mark them deprecated in OpenAPI descriptions, and point consumers to `GET /api/v1/utilities/[slug]/relationships` for the complete graph.
- **Sync & versioning integration**: Register `"utility_relationship"` in `EntityType` (`lib/mod/apply-contribution.ts`) and `ENTITY_TABLES` so relationship edges run through the existing `lib/sync/apply-sync.ts` pipeline (bulk diff, idempotency, `change_batches`, Policy-B human-edit protection, and `entity_versions` history) with zero parallel provenance machinery.

---

## 5. Spatial Footprint & Territory Modeling

### 5.1 Hard rule: do not write JAA or G&T polygons into retail `territories`

`scripts/derive-retail-territories.sql` constructs CommonGrid's non-overlapping retail display layer (`retail_exclusive`) and explicitly filters to retail-serving segments (`INVESTOR_OWNED_UTILITY`, `DISTRIBUTION_COOPERATIVE`, `MUNICIPAL_UTILITY`, `POLITICAL_SUBDIVISION`).

Wholesale agencies (JAAs and G&Ts) do **not** have exclusive retail service territories. Writing an aggregate JAA polygon into `territories` would:
- create stale geometry whenever any member muni's boundary is refined (e.g., via state PUC ArcGIS syncs), and
- risk overlap bugs if a hybrid agency also appears in retail exports.

*(Note on hybrid agencies: a small number of APPA JAAs, such as Grand River Dam Authority in Oklahoma, serve direct industrial/retail accounts in addition to municipal wholesale customers. Keeping `utilities.service_territory_id` nullable allows direct retail geometry to remain separate while `derive-retail-territories.sql` continues excluding `JOINT_ACTION_AGENCY` from retail overlap resolution.)*

### 5.2 Derived member footprint

Because **1,813 of 1,823** municipal utilities already have PostGIS territory geometry in `territories`, a JAA's (or G&T's) spatial footprint can be computed directly from its active member relationships:

```sql
WITH RECURSIVE member_tree AS (
  SELECT ur.member_utility_id, ur.relationship_type, 1 AS depth
  FROM utility_relationships ur
  WHERE ur.provider_utility_id = $1
    AND ur.status = 'active'
    AND ur.deleted_at IS NULL
  UNION ALL
  SELECT ur.member_utility_id, ur.relationship_type, mt.depth + 1
  FROM utility_relationships ur
  JOIN member_tree mt ON ur.provider_utility_id = mt.member_utility_id
  WHERE $2 = true                  -- recursive flag (for super-G&Ts like Basin Electric)
    AND mt.depth < 3               -- bounded depth prevents pathological traversal
    AND ur.status = 'active'
    AND ur.deleted_at IS NULL
)
SELECT DISTINCT ON (u.id)
  u.id, u.slug, u.name, u.segment, u.customer_count, u.jurisdiction,
  mt.relationship_type,
  ST_AsGeoJSON(t.simplified_1km)::json AS geometry
FROM member_tree mt
JOIN utilities u ON u.id = mt.member_utility_id AND u.deleted_at IS NULL
JOIN territories t ON t.region_id = u.service_territory_id AND t.deleted_at IS NULL;
```

**Design choices:**
- **Default response: `FeatureCollection` of individual member polygons** (using `simplified_1km` for fast map rendering, full `geometry` with `?detail=full`). Municipal members of a JAA like UAMPS or AMP are non-contiguous islands across multiple states; keeping them as distinct features lets the map highlight every member boundary while allowing hover/click inspection per muni.
- **Optional dissolved MultiPolygon (`?dissolve=true`)**: Computes `ST_UnaryUnion(ST_Collect(t.simplified_1km))` on demand (HTTP-cached with `s-maxage=3600, stale-while-revalidate=86400`) for analysts downloading a single combined boundary.
- **Coverage metadata**: Every footprint response returns `meta: { memberCount, membersWithTerritory, totalMemberCustomers, states }` so gaps (e.g., 46/50 members mapped) are transparent rather than silent.
- **Customer-count integrity**: Never store summed member customers in `utilities.customer_count` on a JAA or G&T row — that would cause double-counting in national aggregates. Keep `utilities.customer_count` for direct retail customers only (`null` for pure wholesale agencies) and expose `memberCustomerCount` separately in relationship/footprint summaries.

---

## 6. Data Sources, Provenance & Ingestion Pipeline

### 6.1 Source-reality check: what EIA-861 does and does not provide

Before designing adapters, we verified what federal filings actually contain:

- **EIA-861 does NOT publish bilateral buyer↔seller wholesale membership tables.** `Operational_Data` reports aggregate `Sales for Resale` and `Wholesale Power Purchases` MWh/revenue per utility, and `Utility_Data` reports entity type, NERC region, and capability flags (`hasGeneration`, `hasTransmission`, `hasDistribution`). It cannot tell you which municipal utility belongs to UAMPS or ENE.
- **EIA-861 `Utility_Data` + EIA-860 `Utility`/`Plant` DO provide** canonical `eia_id`s, official `eia_name`s, capability flags, NERC regions, and utility-scale plant ownership (`power_plants.utility_id`) for wholesale-only JAAs and G&Ts that were skipped by retail-only ingestion.
- **Authoritative member rosters** live on each agency's public member directory and annual financial reports (CAFRs), anchored by APPA's JAA directory (`https://www.publicpower.org/joint-action-agency-members`, 57 agencies) plus non-APPA municipal cooperatives such as Energy New England (`https://ene.org/your-local-utility`).

### 6.2 Three-layer ingestion architecture

All automated writes flow through `lib/sync/apply-sync.ts` and `lib/sync/resolve-entity.ts` (reusing existing `data_sources` provenance, `change_batches`, and Policy-B human-edit stickiness):

#### Layer 1 — EIA-861 & EIA-860 Wholesale Entity Enrichment
- Register/reuse `eia-861` and `eia-860` in `data_sources`.
- Backfill `eia_id`, `eia_name`, `nerc_region`, `has_generation`, `has_transmission`, and `has_distribution` for the **58 existing G&Ts** (currently 0/58 have `eia_id`) and for EIA-filing JAAs.
- Reclassify existing misclassified JAAs (`WPPI Energy`, `Grand River Dam Authority`, `Badger Power Marketing Authority`, `North Carolina Eastern M P A`, `Sam Rayburn Municipal Power Agny`, and any others found in the audit) to `segment = 'JOINT_ACTION_AGENCY'` via `applySync` so every reclassification is versioned and auditable.
- Link JAA-owned `power_plants` via `eia_id` → `utilities.id` (e.g., UAMPS, Intermountain Power Agency, MEAG, AMP, FMPA, Platte River, NCPA, SCPPA, Energy Northwest).

#### Layer 2 — Curated, Source-Cited JAA Registry & Sync Adapter
Mirrors CommonGrid's established pattern for curated-with-provenance datasets (`data/iou-dr-programs/registry.ts` + `lib/sync/iou-dr-programs.ts` + `scripts/sync-iou-dr-programs.ts`):

1. **Data registry (`data/joint-action-agencies/registry.ts`)** — pure TypeScript data, PR-reviewable, offline unit-testable:
   - **Agency entries**: `slug`, `name`, `shortName` (e.g., `"UAMPS"`, `"ENE"`, `"AMP"`, `"MMWEC"`), `eiaId` (nullable), `website`, `domains` (powers `/api/v1/utilities/resolve`), `jurisdiction`, `sourceUrl`, `asOf`.
   - **Member entries**: list of `{ member: RegistryUtilityRef, relationshipType, scope?, notes?, sourceUrl, asOf }`, where `RegistryUtilityRef` prefers `eiaId` (authoritative) and falls back to `name` + `state` via `resolveUtilityId()`.
2. **Pure mapper (`lib/sync/joint-action-agencies.ts`)**:
   - Declares explicit owned-field allowlists (`JAA_UTILITY_OWNED_FIELDS`, `JAA_RELATIONSHIP_OWNED_FIELDS`) so re-runs never clobber human edits or EIA-owned metrics.
   - Resolves every member through `lib/sync/resolve-entity.ts`. Any unresolved member is emitted to a structured quarantine report (`unresolved[]`) and **never** silently dropped or written with an orphan ID.
   - Emits deterministic `SyncRecord[]` for both `"utility"` and `"utility_relationship"`.
3. **Sync entrypoint (`scripts/sync-joint-action-agencies.ts`)**:
   - Supports `--dry-run`, optional `--verify-urls` link-health check, and `applySync` batch publication under registered `data_sources` IDs (`appa-jaa-directory`, `jaa-member-roster`).
   - Quarterly scheduled GitHub Action verifies source URLs return HTTP 200 and opens a tracking issue on broken links or roster drift — never blindly scraping raw HTML into Postgres.

#### Layer 3 — Community Contributions & Moderation
- Add `utility_relationship` support to the community contribution & moderation flow so utility staff and public contributors can propose new member links, correct relationship scopes, or record member departures with `source_citations`.

---

## 7. API & OpenAPI Contract (Additive, Non-Breaking)

All additions are backwards-compatible and must be reflected in `public/openapi.json` (`npm run openapi`) and `docs/api-integration.md`.

### 7.1 `GET /api/v1/utilities`
- Existing: `?segment=JOINT_ACTION_AGENCY` already works.
- **New query filters:**
  - `memberOf=<slug|id>` — returns utilities that are active members/customers of the specified JAA or G&T.
  - `providerOf=<slug|id>` — returns agencies/G&Ts that serve the specified utility.
  - `relationshipType=<type>` — optional comma-separated filter applied with `memberOf` or `providerOf`.

### 7.2 `GET /api/v1/utilities/[slug]`
- Extend `?include=` to accept `relationships` (alongside existing `iso,rto,ba`):
  - Adds `_relationships`:
    ```json
    {
      "providers": [
        {
          "id": "urel-...",
          "relationshipType": "jaa_member",
          "scope": "project_participant",
          "status": "active",
          "utility": { "id": "...", "slug": "uamps", "name": "Utah Associated Municipal Power Systems", "shortName": "UAMPS", "segment": "JOINT_ACTION_AGENCY" },
          "sourceUrl": "https://www.uamps.com/members",
          "asOf": "2026-12-14T00:00:00Z"
        }
      ],
      "membersCount": 50,
      "memberCustomerCount": 312450,
      "membersPreview": []
    }
    ```
  - Keeping `membersPreview` bounded (e.g., top 20 by customer count) avoids bloating detail payloads for large agencies like AMP (130+ members); full paginated lists use the dedicated sub-route below.

### 7.3 `GET /api/v1/utilities/[slug]/relationships`
Mirrors `GET /api/v1/substations/[slug]/transmission-lines`.
- Cursor-paginated list of relationships for a utility.
- Query params:
  - `direction=all|providers|members` (default `all`)
  - `type=<relationship_type>` (comma-separated)
  - `status=active|historical|all` (default `active`)
  - `recursive=true|false` (default `false`; bounded depth ≤ 3 for multi-tier G&Ts)
- Returns each edge with joined peer utility summary (`id`, `slug`, `name`, `shortName`, `segment`, `jurisdiction`, `customerCount`, `hasTerritory`), `relationshipType`, `scope`, `status`, `effectiveFrom`, `effectiveTo`, `sourceId`, `sourceUrl`, `asOf`.

### 7.4 `GET /api/v1/utilities/[slug]/footprint`
- Returns derived member territory geometry for a JAA or G&T (or any utility with active member relationships):
  - Default: GeoJSON `FeatureCollection` where each feature is a member utility's territory (`simplified_1km` by default; `?detail=full` for full resolution) with member metadata in `properties`.
  - `?dissolve=true`: single dissolved `MultiPolygon` via PostGIS `ST_UnaryUnion`.
  - `?recursive=true`: traverses up to depth 3 for super-G&Ts.
  - Includes `meta: { memberCount, membersWithTerritory, totalMemberCustomers, states }`.
- Cache headers: `public, s-maxage=3600, stale-while-revalidate=86400`.

### 7.5 `POST /api/v1/utilities/resolve`
- Populating `short_name` (`"UAMPS"`, `"ENE"`, `"AMP"`, `"MMWEC"`, `"NCPA"`, `"MEAG"`, `"FMPA"`, `"WPPI"`) and `domains` (`uamps.com`, `ene.org`, `amppartners.org`, etc.) automatically makes JAAs resolvable by acronym, full name, and domain through the existing resolver function with no endpoint contract changes.

---

## 8. UI, Map & Program Integration

All new UI uses `@texturehq/edges` primitives (`Badge`, `DataTable`, `Tabs`, etc.) and must be verified in a mobile viewport before merge.

### 8.1 Explore panel (`components/explorer/panels/UtilityDetailPanel.tsx`) & Map (`ExplorerMap.tsx`)
1. **Remove the 500-row client scan**: Replace `useUtilityList({ limit: 500 })` relationship lookups with a dedicated server-driven SWR hook `useUtilityRelationships(slug)` hitting `GET /api/v1/utilities/[slug]/relationships`.
2. **Upstream agencies on member utilities (munis & co-ops)**:
   - Render a **Wholesale Agencies & Providers** section showing every active provider (e.g., `Energy New England · Program Administrator`, `MMWEC · Joint Action Agency`, `Tri-State G&T · G&T Member`) with click-through navigation.
3. **Member utilities & rolled-up stats on JAAs & G&Ts**:
   - In the KV summary table, when `membersCount > 0`, display **Member Utilities** count and **Combined Member Customers** (explicitly labeled so it is never confused with direct retail customers).
   - Render a **Member Utilities** list (expandable / paginated, showing segment, state, and customer count, clickable to jump to any member).
4. **Derived footprint map highlighting**:
   - When a utility has `serviceTerritoryId === null` and active members, fetch `GET /api/v1/utilities/[slug]/footprint` and pass the returned `FeatureCollection` to `setHighlight(...)` (and fit map bounds to the footprint).
   - Remove the dead `["==", ["get", "transmissionProviderId"], selectedUtilityId]` PMTiles filter in `ExplorerMap.tsx`, which never matches today and cannot represent multi-agency memberships.
   - Update `DownloadTerritoryButton` to offer **Download Member Footprint (GeoJSON)** when a utility has a derived footprint.

### 8.2 Full entity page (`app/(shell)/grid-operators/[slug]/page.tsx`)
- Switch `generationMembers` / `transmissionMembers` from client-side filtering to `useUtilityRelationships(slug)`.
- Replace the single-FK `"Utility Relationships"` cards and `"Served Utilities"` table with typed relationship cards (grouped by provider role) and a `"Member Utilities"` `DataTable` including `Relationship` and `Scope` badges plus provenance tooltips.
- Render the interactive territory map using the derived footprint GeoJSON whenever `serviceTerritoryId` is null and `members.length > 0`.

### 8.3 Shared programs (`programs.organizations`)
Many JAA and G&T programs are administered centrally on behalf of member utilities (for example, Energy New England administering residential EV, heat-pump, and demand-response rebates across 23 MLPs).

- **Storage rule (no duplication):** Store one canonical `programs` row linked to the agency in `programs.organizations` (`{ entityId: "energy-new-england", role: "ADMINISTRATOR" }`). If a program is opt-in for only a subset of members (common for project-based JAAs like UAMPS or MMWEC), list those participating member slugs in `programs.organizations` with `role: "PARTICIPATING_UTILITY"` (or `SPONSOR`).
- **Read/query rule:** Add an optional query parameter `?includeProviderPrograms=true` on `GET /api/v1/programs?organization=<member-slug>` that also returns programs whose `organizations` include an active `provider_utility_id` of `<member-slug>` where `relationship_type = 'program_administrator'` (tagged in the response with `_viaProvider: { slug, name, relationshipType }`).
- **UI rule:** On a member utility's detail view, show directly linked programs first, followed by agency-administered programs with a clear `"Administered via Energy New England"` badge — never duplicating enrollment or MW targets across member totals.

---

## 9. Phased Rollout Plan

Ship incrementally in four self-contained PRs/milestones so data and UX value land early without a multi-month big bang:

1. **Phase 1 — Schema, G&T Backfill & Core API (delivers CG-291 + CG-381 foundation)**
   - Drizzle migration for `utility_relationships` table, CHECK constraints, partial unique index, and `data_sources` seed rows (`appa-jaa-directory`, `jaa-member-roster`).
   - Register `"utility_relationship"` in `EntityType` / `applySync`.
   - Idempotent backfill migrating all 653 existing G&T `generation_provider_id` links into `utility_relationships` (`gt_member`).
   - Ship `GET /api/v1/utilities/[slug]/relationships`, `GET /api/v1/utilities/[slug]/footprint`, `?include=relationships`, and `memberOf`/`providerOf` filters; update `DB-SCHEMA.md`, `docs/api-integration.md`, and `public/openapi.json`.
   - Unit + integration tests covering multi-parent edges, multi-tier recursion, soft deletes, and footprint aggregation.

2. **Phase 2 — JAA Reclassification, EIA Wholesale Enrichment & Wave 1 Registry**
   - Reclassify the 5+ existing misclassified JAAs (`WPPI Energy`, `Grand River Dam Authority`, `Badger Power Marketing Authority`, `North Carolina Eastern M P A`, `Sam Rayburn Municipal Power Agny`, etc.) to `JOINT_ACTION_AGENCY`.
   - Run EIA-861/860 wholesale enrichment to backfill `eia_id` + capability flags on existing G&Ts (currently 0/58) and EIA-filing JAAs, and link JAA-owned `power_plants`.
   - Ship `data/joint-action-agencies/registry.ts` + pure mapper + sync script with **Wave 1**: **ENE**, **UAMPS**, and ~12–15 largest APPA JAAs (AMP, MEAG Power, WPPI Energy, NCPA, SCPPA, FMPA, MMWEC, IMPA, IMEA, Platte River Power Authority, Energy Northwest, Missouri River Energy Services, OMPA, TANC) with verified member edges.
   - Follow immediately with **Wave 2** completing all 57 APPA JAA members.

3. **Phase 3 — Explore Map, Detail Pages & Program Attribution**
   - Add `useUtilityRelationships` and `useUtilityFootprint` hooks.
   - Update `UtilityDetailPanel.tsx`, `ExplorerMap.tsx`, and `app/(shell)/grid-operators/[slug]/page.tsx` to display relationships, combined member metrics, and derived member footprints (removing the 500-row client scan and dead tile filter).
   - Add `?includeProviderPrograms=true` and `"Administered via <Agency>"` attribution on member utility pages.

4. **Phase 4 — Community Editing & Drift Checks**
   - Enable `utility_relationship` submissions through the community contribution & moderation queue.
   - Add a quarterly link-health check workflow for JAA roster source URLs.

---

## 10. Risks & Early Warning Signals

| Risk | Why it matters | Early warning signal & mitigation |
|---|---|---|
| **Double-counting retail customers or program capacity** | Summing `utilities.customer_count` nationally would overcount if member totals were written to JAA/G&T rows. | Never write member sums to `utilities.customer_count`; return `memberCustomerCount` as a separate computed field and assert in tests that wholesale JAAs have `customerCount === null` (unless EIA-861 reports direct retail customers). |
| **Retail territory overlap from hybrid JAAs** | Agencies like GRDA have direct retail industrial accounts and wholesale muni members. | Keep `JOINT_ACTION_AGENCY` excluded from `scripts/derive-retail-territories.sql` `retail_exclusive`; verify `.tmp-territories-audit.json` reports zero new overlaps after reclassification. |
| **Unresolved member utilities (~10–15% tail)** | Small towns, special service districts, or punctuation differences (`Mt. Pleasant` vs. `Mount Pleasant`) can miss naive name matching. | Resolve via `eiaId` first in `registry.ts`; fail CI or emit an explicit quarantine report for any unresolved member instead of silently dropping edges. |
| **Stale member rosters** | Munis occasionally join or leave agencies or change procurement providers. | Require `sourceUrl` + `asOf` on every registry entry, run quarterly URL health checks, and open relationship editing to community contributions with citations. |
| **Slow footprint union queries on large agencies (AMP: 130+ munis)** | `ST_UnaryUnion` over 130 full-resolution polygons can take seconds. | Default to `FeatureCollection` of `simplified_1km` geometries (no union needed); only run `ST_UnaryUnion` on `?dissolve=true` against `simplified_1km` with CDN caching (`s-maxage=3600`). |

---

## 11. Open Decisions for Review

1. **ENE & municipal service cooperatives under `JOINT_ACTION_AGENCY`?**  
   Recommend **yes** (Option A in §3.1): classify ENE as `JOINT_ACTION_AGENCY` and distinguish equity owners vs. procurement/program-administration participants via `utility_relationships.relationship_type` + `scope`. Confirm vs. creating a separate segment.
2. **Unify `CG-291` (G&Ts) and `CG-381` (JAAs) on one `utility_relationships` table?**  
   Recommend **yes**: backfill all 653 existing G&T `generation_provider_id` links in Phase 1, keep the legacy FK columns for backwards compatibility, and build one API/UI surface for both.
3. **Program attribution on member utilities:**  
   Recommend linking agency-run programs to the JAA (plus explicit participating members when opt-in) and surfacing them on member utility views via `?includeProviderPrograms=true` with an `"Administered via <Agency>"` badge, rather than duplicating program rows per member.
4. **Wave 1 agency scope:**  
   Recommend starting Wave 1 with **ENE**, **UAMPS**, and the ~12–15 largest APPA JAAs (listed in §9 Phase 2) to validate the end-to-end pipeline and UI quickly, then filling out the remaining APPA 57 in Wave 2.
