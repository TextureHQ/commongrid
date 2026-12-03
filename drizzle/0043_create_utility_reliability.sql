-- Utility reliability: the SAIDI, SAIFI and CAIDI indices utilities report on
-- the EIA-861 Reliability schedule.
--
-- One row per utility, state, data year and reporting standard. Rows carry the
-- EIA utility number and join to utilities.eia_id. The upstream source
-- ('eia-861') is already registered in data_sources.

CREATE TABLE IF NOT EXISTS "utility_reliability" (
  "eia_id" text NOT NULL,
  "state" text NOT NULL,
  "data_year" integer NOT NULL,
  "standard" text NOT NULL,
  "saidi_with_med" double precision,
  "saifi_with_med" double precision,
  "caidi_with_med" double precision,
  "saidi_without_med" double precision,
  "saifi_without_med" double precision,
  "caidi_without_med" double precision,
  "saidi_loss_of_supply_removed" double precision,
  "saifi_loss_of_supply_removed" double precision,
  "caidi_loss_of_supply_removed" double precision,
  "customer_count" integer,
  "highest_distribution_voltage_kv" double precision,
  "outages_recorded_automatically" boolean,
  "inactive_accounts_included" boolean,
  "momentary_interruption_definition" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,

  CONSTRAINT "utility_reliability_eia_id_state_data_year_standard_pk"
    PRIMARY KEY ("eia_id", "state", "data_year", "standard"),
  CONSTRAINT "utility_reliability_standard_check" CHECK ("standard" IN ('ieee', 'other'))
);

CREATE INDEX IF NOT EXISTS "idx_utility_reliability_data_year" ON "utility_reliability" ("data_year");

-- Grant commongrid_sync the privileges the annual sync needs. Guarded on the
-- role's existence so local dev and fresh CI databases are unaffected.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'commongrid_sync') THEN
    GRANT SELECT, INSERT, UPDATE ON public.utility_reliability TO commongrid_sync;
  END IF;
END $$;
