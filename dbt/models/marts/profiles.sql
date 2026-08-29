{{
    config(
        materialized='table',
        unique_key = ['user_id'],
        transient=false,
    )
}}


with profiles as (

    select *
    from {{ ref('stg_profiles') }}

),

enriched as (

    select
        user_id,
        screen_name,
        created_at,

        -- Account age
        datediff('day', created_at::date, current_date) as account_age_days,
        datediff('month', created_at::date, current_date) as account_age_months,
        datediff('year', created_at::date, current_date) as account_age_years,

        -- Creation dates
        date_trunc('day', created_at) as created_date,
        date_trunc('week', created_at) as created_week,
        date_trunc('month', created_at) as created_month,
        date_trunc('quarter', created_at) as created_quarter,
        date_trunc('year', created_at) as created_year,

        -- Creation attributes
        dayofweek(created_at) as created_day_of_week,
        dayname(created_at) as created_day_name,
        month(created_at) as created_month_number,
        monthname(created_at) as created_month_name,
        quarter(created_at) as created_quarter_number,
        year(created_at) as created_year_number,
        hour(created_at) as created_hour,

        -- Account age bucket
        case
            when created_at >= current_timestamp - interval '30 days'
                then 'last_30_days'
            when created_at >= current_timestamp - interval '90 days'
                then '31_90_days'
            when created_at >= current_timestamp - interval '1 year'
                then '3_12_months'
            when created_at >= current_timestamp - interval '3 years'
                then '1_3_years'
            else '3_plus_years'
        end as account_age_bucket,

        -- Screen name characteristics
        length(screen_name) as screen_name_length,

    from profiles

)

select *
from enriched