ALTER TABLE "IntegrationConnection" ADD COLUMN "catchUpStartedAt" TIMESTAMP(3);

-- Older workers do not update this column. Clear the clock whenever any worker
-- drains or resets a backlog so a later backlog cannot inherit its start time.
CREATE FUNCTION clear_integration_catch_up_clock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."catchUpStartedAt" := NULL;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "IntegrationConnection_clear_catch_up_clock"
BEFORE UPDATE ON "IntegrationConnection"
FOR EACH ROW
WHEN (NEW."catchUpStartedAt" IS NOT NULL AND (NEW."remaining" = 0 OR NOT NEW."initialised"))
EXECUTE FUNCTION clear_integration_catch_up_clock();
