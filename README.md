# NordCart Studio

Campaign management system with a block-based editor, versioned publishing, and storefront rendering.

## Quick Start

```bash
# 1. Start MySQL
npm run dev:db

# 2. Install dependencies
npm install

# 3. Run all services
npm run dev
```

## Services

| Service    | Port | Description                          |
|------------|------|--------------------------------------|
| Admin      | 5173 | Block-based campaign editor          |
| Storefront | 5174 | Renders active published campaigns   |
| API        | 4000 | Express API with MySQL persistence   |
| MySQL      | 3306 | Docker container                     |

## Project Structure

```
nordcart-studio/
  apps/
    admin/          # React+Vite TS, schema-driven campaign editor
    storefront/     # React+Vite TS, renders active campaign
  services/
    api/            # Node.js API, MySQL storage
  packages/
    shared/         # Shared TS types + Zod schemas
  docker-compose.yml
```

## Architecture

- **Block Registry**: Each block type (hero, coupon, productGrid) is defined by a schema, defaults, inspector component, and renderer component
- **Versioning**: Each publish creates an immutable snapshot. Storefront always reads the latest published version
- **Schema-driven**: Zod schemas validate block data in both admin and API
