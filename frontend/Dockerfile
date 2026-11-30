# syntax=docker/dockerfile:1

FROM node:26.13.1-alpine AS build
WORKDIR /app

# Install dependencies first for better layer caching.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Public settings are build-time values: PUBLIC_API_BASE is baked into the client bundle
# via $env/static/public, and PRERENDER_ORIGIN becomes the origin of the
# canonical/hreflang/Open Graph URLs and sitemap.xml written during the build.
ARG PUBLIC_API_BASE=http://localhost:8080/v1
ARG PUBLIC_GOOGLE_CLIENT_ID=
ARG PRERENDER_ORIGIN=https://morsewell.com
# Opt-in test-environment notice. False (the default) keeps production quiet.
ARG PUBLIC_TEST_ENVIRONMENT=false
ARG PUBLIC_OFFICIAL_URL=https://morsewell.com
ENV PUBLIC_API_BASE=$PUBLIC_API_BASE
ENV PUBLIC_GOOGLE_CLIENT_ID=$PUBLIC_GOOGLE_CLIENT_ID
ENV PRERENDER_ORIGIN=$PRERENDER_ORIGIN
ENV PUBLIC_TEST_ENVIRONMENT=$PUBLIC_TEST_ENVIRONMENT
ENV PUBLIC_OFFICIAL_URL=$PUBLIC_OFFICIAL_URL

# Generate .svelte-kit files in clean build environments, gate on the message,
# SEO and type checks, then build.
RUN npm run prepare && npm run verify && npm run build

# The output is a fully static site (prerendered pages, assets, fallback 404).
FROM nginx:1.31.8-alpine

# CVE-2026-111497: refresh the native decoder even with a cached base image.
RUN apk add --no-cache "brotli-libs>=1.2.1"

# Test builds get an environment-specific noindex policy. Production builds leave
# the include directory empty, so response headers stay unchanged there.
ARG PUBLIC_TEST_ENVIRONMENT=false
RUN mkdir -p /etc/nginx/morsewell/robots && \
    if [ "$PUBLIC_TEST_ENVIRONMENT" = "true" ]; then \
      printf '%s\n' 'add_header X-Robots-Tag "noindex, nofollow" always;' \
        > /etc/nginx/morsewell/robots/test-environment.conf; \
    fi

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/build /usr/share/nginx/html

EXPOSE 80
