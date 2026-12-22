# syntax=docker/dockerfile:1

FROM node:26.13.1-alpine AS build
WORKDIR /app

# Install dependencies first for better layer caching.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Neutral same-origin fallback for offline startup. SEO always targets production.
ENV PUBLIC_API_BASE=/v1 PRERENDER_ORIGIN=https://morsewell.com

# Generate .svelte-kit files in clean build environments, gate on the message,
# SEO and type checks, then build.
RUN npm run prepare && npm run verify && npm run build && node scripts/csp-hashes.mjs > /app/script-hashes

# The output is a fully static site (prerendered pages, assets, fallback 404).
FROM nginx:1.31.11-alpine

# CVE-2026-111497: refresh the native decoder even with a cached base image.
RUN apk add --no-cache "brotli-libs>=1.2.1"

COPY runtime-config.sh /docker-entrypoint.d/40-morsewell.sh
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/script-hashes /etc/nginx/morsewell/script-hashes
COPY --from=build /app/build /usr/share/nginx/html

EXPOSE 80
