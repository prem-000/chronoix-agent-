import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '30s', target: 5 },   // Baseline
    { duration: '30s', target: 25 },  // Small load
    { duration: '1m', target: 50 },   // Medium load
    { duration: '1m', target: 100 },  // Stress
    { duration: '30s', target: 5 },   // Recovery
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1500'],
  },
};

const BASE_URL = __ENV.CHRONIX_API_URL || 'http://127.0.0.1:8787';

export function setup() {
  if (__ENV.CHRONIX_AUTH_TOKEN) {
    return { token: __ENV.CHRONIX_AUTH_TOKEN };
  }

  const email = __ENV.CHRONIX_LOAD_EMAIL || `k6-load-${Date.now()}@example.com`;
  const password = __ENV.CHRONIX_LOAD_PASSWORD || 'k6-load-password-123';
  const jsonHeaders = { 'Content-Type': 'application/json' };

  http.post(
    `${BASE_URL}/v1/auth/register`,
    JSON.stringify({ email, password }),
    { headers: jsonHeaders },
  );

  const login = http.post(
    `${BASE_URL}/v1/auth/login`,
    JSON.stringify({ email, password }),
    { headers: jsonHeaders },
  );
  const body = login.json();
  return { token: body && body.token ? body.token : '' };
}

export default function (data) {
  const headers = {
    Authorization: `Bearer ${data.token}`,
    'Content-Type': 'application/json',
  };

  const health = http.get(`${BASE_URL}/v1/health`);
  check(health, { 'health 200': (r) => r.status === 200 });

  const conv = http.post(
    `${BASE_URL}/api/conversations`,
    JSON.stringify({ title: 'k6 load test', workspace_id: null }),
    { headers },
  );
  check(conv, { 'conversation created': (r) => r.status === 201 });

  sleep(0.5);
}
