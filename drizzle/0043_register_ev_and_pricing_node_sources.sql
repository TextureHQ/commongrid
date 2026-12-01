-- Register the upstream sources the EV charging and pricing node syncs publish
-- under. applySync writes entity_versions rows with source_id FKs, so a sync
-- whose source row is missing fails on its first created or changed record.
--
-- 'afdc' and 'eia-860' are federal datasets. The seven grid-operator ids label
-- the hubs, zones and SUBLAPs curated in scripts/sync-pricing-nodes.ts from each
-- operator's public material. Like 'iou-dr-curated' in 0030 that is an
-- editorial catalog, so authority_tier 'community' and cadence 'on-demand'.
--
-- Idempotent: ON CONFLICT DO NOTHING so a database that already holds any of
-- these rows keeps them unchanged.
INSERT INTO "data_sources" ("id", "display_name", "authority_tier", "cadence", "homepage_url") VALUES
  ('afdc', 'Alternative Fuels Data Center', 'federal', 'irregular', 'https://afdc.energy.gov/'),
  ('eia-860', 'EIA Form 860', 'federal', 'annual', 'https://www.eia.gov/electricity/data/eia860/'),
  ('caiso-oasis', 'CAISO OASIS', 'community', 'on-demand', 'https://oasis.caiso.com/'),
  ('ercot', 'Electric Reliability Council of Texas', 'community', 'on-demand', 'https://www.ercot.com'),
  ('isone', 'ISO New England', 'community', 'on-demand', 'https://www.iso-ne.com'),
  ('miso', 'Midcontinent Independent System Operator', 'community', 'on-demand', 'https://www.misoenergy.org'),
  ('nyiso', 'New York Independent System Operator', 'community', 'on-demand', 'https://www.nyiso.com'),
  ('pjm', 'PJM Interconnection', 'community', 'on-demand', 'https://www.pjm.com'),
  ('spp', 'Southwest Power Pool', 'community', 'on-demand', 'https://www.spp.org')
ON CONFLICT ("id") DO NOTHING;
