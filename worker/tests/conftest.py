import os

# The fixtures use fixed December dates, so switch the production default (last 7 days only) off for tests.
os.environ["BACKFILL_DAYS"] = "0"
