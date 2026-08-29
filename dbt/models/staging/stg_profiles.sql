
with source as (
    select * from {{ source('duckdb', 'raw_profiles') }}
),

base as (

    select
        id as user_id,
        screen_name,
        {{ random_date('2010-01-01', '2026-07-31') }} as created_at
    from source
)

select * from base
