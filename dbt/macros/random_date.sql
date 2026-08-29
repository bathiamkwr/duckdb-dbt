{% macro random_date(start_date, end_date) %}

    (
        DATE '{{ start_date }}'
        + INTERVAL (
            floor(
                random() *
                (DATE '{{ end_date }}' - DATE '{{ start_date }}')
            )
        ) DAY
    )

{% endmacro %}