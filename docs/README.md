# API documentation

The Phirivo API is an Express service backed by MongoDB. These documents describe the implementation in this repository.

## Architecture guides

- [Backend architecture](./architecture/backend.md) — startup, module boundaries, auth, and business flows.
- [API reference](./architecture/api-reference.md) — route groups, access requirements, and endpoint responsibilities.
- [Data model](./architecture/data-model.md) — collections, relationships, statuses, and indexes.
- [Operations and deployment](./architecture/operations.md) — configuration, local commands, and deployment notes.

The companion client repository contains cross-service documentation under `phirivo-client/docs/architecture/`, including the system overview and client/API integration guide.

## Scope

This documentation records observed source behavior. It is not a security audit or a guarantee that external services are configured.
