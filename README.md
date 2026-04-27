# Arrendamientos CO — Módulo de Scraping

Módulo de scraping de arrendamientos de casas integrado al proyecto de autenticación existente (Next.js + Prisma + JWT).

## Qué se agregó (sin tocar tu auth)

- **Prisma**: 2 modelos nuevos → `ScrapingFuente` y `Arrendamiento`.
- **Middleware**: protección de `/api/scraping/*` con la misma lógica que ya tenías.
- **API**: CRUD de fuentes, ejecutar scraping manual, listar arrendamientos.
- **Servicio** `src/services/scraping.ts`: lógica de scraping comentada paso a paso.
- **Cron** `src/lib/cron.ts`: ejecución automática cada 6 horas con `node-cron`.
- **UI**:
  - `/arrendamientos` — visible para `USER` y `ADMIN`
  - `/admin` — solo `ADMIN`, con CRUD + botón de ejecutar
  - Navbar adaptativo según rol
  - Paleta esmeralda/teal con look iOS (rounded-2xl/3xl, glassmorphism, sin emojis)

## Instalación

```bash
npm install
npx prisma generate
npx prisma migrate dev --name add_scraping
npm run dev
```

## Variables de entorno (`.env`)

```env
DATABASE_URL="postgresql://usuario:pass@localhost:5432/midb"
ACCESS_SECRET="cambia_esto"
REFRESH_SECRET="cambia_esto_tambien"
```

## Crear los 2 roles para probar

Después de registrar 2 usuarios, en `psql` o en Prisma Studio (`npx prisma studio`) cambia el rol de uno a `ADMIN`:

```sql
UPDATE "User" SET role = 'ADMIN' WHERE email = 'admin@test.com';
```

- **USER** → solo ve `/arrendamientos`. Si intenta entrar a `/admin` lo redirige.
- **ADMIN** → ve `/arrendamientos` y `/admin`, puede crear/editar/borrar fuentes y ejecutar scraping.

## Endpoints

Todos requieren `Authorization: Bearer <accessToken>`.

| Método | Ruta | Roles |
|--------|------|-------|
| GET | `/api/scraping/fuentes` | USER + ADMIN |
| POST | `/api/scraping/fuentes` | ADMIN |
| PUT | `/api/scraping/fuentes/:id` | ADMIN |
| DELETE | `/api/scraping/fuentes/:id` | ADMIN |
| GET | `/api/scraping/arrendamientos` | USER + ADMIN |
| POST | `/api/scraping/ejecutar` | ADMIN |

## Fuentes JSON públicas para probar

Como las páginas grandes (Inmuebles24, Finca Raíz) bloquean el scraping y requieren parsear HTML, para empezar usá una de estas que devuelven JSON puro:

### Opción 1 — JSONPlaceholder (mock genérico, siempre funciona)

```
https://jsonplaceholder.typicode.com/posts
```

El servicio ya está preparado para mapear `title` y le inventa un precio si la fuente no lo trae. Útil solo para verificar que el flujo funciona.

### Opción 2 — Mockaroo / mock.estate (datos realistas)

Podés generar tu propio JSON en https://mockaroo.com con campos `titulo`, `precio`, `ubicacion`, `descripcion`, `url` y exponerlo como API.

### Opción 3 — Crear tu propio endpoint mock dentro del mismo proyecto

Ya en producción, podés apuntar el scraping a un endpoint propio o a Inmuebles24 con una librería de parsing HTML. Por ahora, JSON keep it simple.

## Flujo de prueba sugerido

1. Login con un usuario `ADMIN`.
2. Ir a `/admin`.
3. Crear una fuente, ej:
   - Nombre: `Mock JSON Test`
   - URL: `https://jsonplaceholder.typicode.com/posts`
4. Click en "Ejecutar scraping ahora".
5. Ir a `/arrendamientos` y ver los resultados.
6. Hacer logout, login con un `USER`, intentar abrir `/admin` → te redirige.

## Dónde está cada cosa

```
prisma/schema.prisma                          ← modelos nuevos
src/middleware.ts                             ← protección rutas /api/scraping
src/services/scraping.ts                      ← lógica del scraping (comentada)
src/lib/cron.ts                               ← cron job cada 6h
src/hooks/useAuth.ts                          ← sesión + fetchAuth con refresh
src/app/api/scraping/fuentes/route.ts         ← GET, POST
src/app/api/scraping/fuentes/[id]/route.ts    ← PUT, DELETE
src/app/api/scraping/ejecutar/route.ts        ← POST manual
src/app/api/scraping/arrendamientos/route.ts  ← GET listado
src/app/(dashboard)/arrendamientos/page.tsx   ← vista USER + ADMIN
src/app/(dashboard)/admin/page.tsx            ← panel ADMIN
src/components/ui/Navbar.tsx                  ← nav adaptativo
```
