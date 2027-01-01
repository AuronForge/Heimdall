-- =============================================================================
-- Heimdall Platform - PostgreSQL Database Initialization
-- Creates two isolated databases:
--   1. zitadel  -> Zitadel Identity Provider
--   2. heimdall -> Heimdall API (entitlements, audit, token exchange metadata)
-- =============================================================================

-- Create dedicated database for Zitadel
CREATE DATABASE zitadel;

-- Create dedicated database for Heimdall API
CREATE DATABASE heimdall;

-- Optional: prepare extensions in the heimdall database
\connect heimdall;
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
