import { defineEnvVars } from '@sveltejs/kit/env';
import { parseOfficialSiteUrl, parseTestEnvironmentFlag } from './lib/test-environment';

export const variables = defineEnvVars({
  PUBLIC_API_BASE: {
    public: true,
    static: true
  },
  PUBLIC_GOOGLE_CLIENT_ID: {
    public: true,
    static: true,
    schema: (value) => {
      if (!value) return '';
      if (
        value.length > 255 ||
        !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(value)
      )
        throw new Error('PUBLIC_GOOGLE_CLIENT_ID must be a Google web client ID');
      return value;
    }
  },
  PUBLIC_TEST_ENVIRONMENT: {
    public: true,
    static: true,
    description: 'Show the first-visit test-site notice (explicit true only, default false)',
    schema: (value) => parseTestEnvironmentFlag(value)
  },
  PUBLIC_OFFICIAL_URL: {
    public: true,
    static: true,
    description: 'Official production site linked from the test notice',
    schema: (value) => parseOfficialSiteUrl(value)
  }
});
