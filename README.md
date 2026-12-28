# BookNook Server

Backend REST API for **BookNook**, built with Express.js and MongoDB. It handles book catalog management, ImgBB image uploads, borrow/return tracking with atomic copy updates, user profiles, and JWT / BetterAuth JWKS authentication.

## Features

- **Book Catalog CRUD:** Public endpoints to list and view books (`?email=` and `?limit=` filters, sorted newest first) and JWT-protected endpoints to create, update, and delete books with ownership checks.
- **Atomic Borrow & Return:** Prevents borrowing the same book twice concurrently, atomically decrements `totalCopies` on borrow, and increments `totalCopies` and `returnedCount` on return.
- **Image Uploads:** Accepts `multipart/form-data` via Multer and uploads book covers and profile photos to ImgBB.
- **Dual JWT Verification:** Verifies BetterAuth JWKS tokens (`jose`) and falls back to symmetric `JWT_SECRET` tokens (`jsonwebtoken`).
- **Profile & Stats:** Computes shared, borrowed, and returned book counts per user and supports profile updates.

## API Endpoints

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/` | Public | Health check |
| `GET` | `/books` | Public | Get all books (supports `?email=` and `?limit=`) |
| `GET` | `/books/:id` | Public | Get a single book by ID |
| `POST` | `/books` | JWT | Add a new book (with image upload or URL) |
| `PATCH` | `/books/:id` | JWT | Update a book owned by the user |
| `DELETE` | `/books/:id` | JWT | Delete a book owned by the user |
| `POST` | `/borrows` | JWT | Borrow a book and decrement `totalCopies` |
| `GET` | `/borrows` | JWT | Get borrows for the logged-in user |
| `DELETE` | `/borrows/:id` | JWT | Return a borrowed book and increment `totalCopies` |
| `GET` | `/profile` | JWT | Get user profile and library stats |
| `PATCH` | `/profile` | JWT | Update user name and profile photo |
| `POST` | `/auth/register` | Public | Register a new user |
| `POST` | `/auth/login` | Public | Authenticate user and issue JWT |
| `GET` | `/auth/me` | JWT | Verify token and return current user |
| `POST` | `/auth/google` | Public | Issue JWT for Google-authenticated users |

## Tech Stack

- **Runtime & Framework:** Node.js, Express 5
- **Database:** MongoDB (`mongodb` driver)
- **Auth & Security:** `jose` (JWKS), `jsonwebtoken`, `bcryptjs`, `cors`
- **File Uploads:** `multer` + ImgBB API

## Getting Started

1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure environment variables in `.env` (see `.env.example`):
   - `PORT` (defaults to `5000`)
   - `MONGODB_URI`
   - `IMGBB_API_KEY`
   - `JWT_SECRET`
   - `BETTER_AUTH_URL`
3. Start the development server:
   ```bash
   npm run dev
   ```
