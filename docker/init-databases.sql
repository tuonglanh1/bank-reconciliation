-- One database and one user per service: neither can read the other's tables.
CREATE USER import_service PASSWORD 'import_service';
CREATE DATABASE import_service OWNER import_service;
REVOKE CONNECT ON DATABASE import_service FROM PUBLIC;

CREATE USER transaction_service PASSWORD 'transaction_service';
CREATE DATABASE transaction_service OWNER transaction_service;
REVOKE CONNECT ON DATABASE transaction_service FROM PUBLIC;
