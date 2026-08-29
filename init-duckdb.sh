mkdir -p .db

duckdb .db/dbt.duckdb <<EOF
SELECT 1;

CREATE TABLE raw_profiles AS
SELECT *
FROM read_csv_auto('<path to cs files>/*.csv');

EOF
