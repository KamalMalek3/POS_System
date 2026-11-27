#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DB_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
MIGRATIONS_DIR="${DB_DIR}/migrations"
SEEDS_DIR="${DB_DIR}/seeds"

PGHOST="${PGHOST:-localhost}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-postgres}"
PGPASSWORD="${PGPASSWORD:-postgres}"
TARGET_DB="${PGDATABASE:-pos_system}"
CREATE_DB=false
RUN_SEEDS=false

usage() {
    cat <<EOF
Usage: $(basename "$0") [--db <name>] [--create-db] [--seed]

Options:
  --db <name>    Target database name (default: \${PGDATABASE:-pos_system})
  --create-db    Create target database if it does not already exist
  --seed         Execute database/seeds/*.sql after applying migrations
  -h, --help     Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --db)
            if [[ $# -lt 2 ]]; then
                echo "Error: --db requires a database name" >&2
                exit 1
            fi
            TARGET_DB="$2"
            shift 2
            ;;
        --create-db)
            CREATE_DB=true
            shift
            ;;
        --seed)
            RUN_SEEDS=true
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            usage >&2
            exit 1
            ;;
    esac
done

if [[ ! "$TARGET_DB" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]]; then
    echo "Error: Invalid database identifier '$TARGET_DB'" >&2
    exit 1
fi

export PGPASSWORD

psql_admin() {
    psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 -At "$@"
}

psql_target() {
    psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$TARGET_DB" -v ON_ERROR_STOP=1 "$@"
}

if [[ "$CREATE_DB" == "true" ]]; then
    DB_EXISTS="$(psql_admin -c "SELECT 1 FROM pg_database WHERE datname = '${TARGET_DB}';")"
    if [[ "$DB_EXISTS" != "1" ]]; then
        echo "Creating database '${TARGET_DB}'..."
        psql_admin -c "CREATE DATABASE \"${TARGET_DB}\" WITH ENCODING 'UTF8';" >/dev/null
    else
        echo "Database '${TARGET_DB}' already exists."
    fi
fi

echo "Ensuring public.schema_migrations exists in '${TARGET_DB}'..."
psql_target -q -c "
CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version    TEXT PRIMARY KEY,
    filename   TEXT NOT NULL UNIQUE,
    checksum   TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
"

shopt -s nullglob
MIGRATION_FILES=("${MIGRATIONS_DIR}"/*.sql)
if [[ ${#MIGRATION_FILES[@]} -eq 0 ]]; then
    echo "No migration files found in ${MIGRATIONS_DIR}" >&2
    exit 1
fi

IFS=$'\n' MIGRATION_FILES=($(printf '%s\n' "${MIGRATION_FILES[@]}" | sort))
unset IFS

for file in "${MIGRATION_FILES[@]}"; do
    filename="$(basename "$file")"
    version="${filename%.sql}"
    checksum="$(sha256sum "$file" | awk '{print $1}')"

    recorded_checksum="$(psql_target -At -c "SELECT checksum FROM public.schema_migrations WHERE version = '${version}';")"

    if [[ -n "$recorded_checksum" ]]; then
        if [[ "$recorded_checksum" != "$checksum" ]]; then
            echo "ERROR: Checksum mismatch for already-applied migration '${filename}'!" >&2
            echo "  Expected: ${recorded_checksum}" >&2
            echo "  Actual:   ${checksum}" >&2
            exit 1
        fi
        echo "  [skip]  ${filename} (already applied)"
        continue
    fi

    echo "  [apply] ${filename}..."
    {
        cat "$file"
        printf "\nINSERT INTO public.schema_migrations (version, filename, checksum) VALUES ('%s', '%s', '%s');\n" \
            "$version" "$filename" "$checksum"
    } | psql_target -q --single-transaction -f -
    echo "  [done]  ${filename}"
done

if [[ "$RUN_SEEDS" == "true" ]]; then
    SEED_FILES=("${SEEDS_DIR}"/*.sql)
    if [[ ${#SEED_FILES[@]} -gt 0 ]]; then
        IFS=$'\n' SEED_FILES=($(printf '%s\n' "${SEED_FILES[@]}" | sort))
        unset IFS
        for seed in "${SEED_FILES[@]}"; do
            seed_name="$(basename "$seed")"
            echo "  [seed]  ${seed_name}..."
            psql_target -q --single-transaction -f "$seed"
            echo "  [done]  ${seed_name}"
        done
    fi
fi

echo "Migration run complete for '${TARGET_DB}'."
