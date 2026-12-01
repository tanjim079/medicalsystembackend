import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import morgan from 'morgan';

import { logger } from './config/logger.js';
import { swaggerSpec } from './config/swagger.js';
import routes from './routes/index.js';
import { errorHandler } from './middleware/errorHandler.js';
import { apiIpCeiling, apiLimiter } from './middleware/rateLimiters.js';
import { resolveTrustProxy } from './config/rateLimits.js';

const app = express();

// Identify the real client behind Render's proxy. Without this, req.ip is the proxy's address
// for every visitor and all users share one rate-limit bucket. See src/config/rateLimits.js.
const trustProxy = resolveTrustProxy();
app.set('trust proxy', trustProxy.value);
if (trustProxy.warning) logger.warn(`[Proxy] ${trustProxy.warning}`);
logger.info(`[Proxy] trust proxy = ${JSON.stringify(trustProxy.value)}`);

// CORS MUST be before rate limiter and other middlewares to handle preflight.
// Expose rate-limit headers so the frontend (another origin) can read the retry time.
app.use(cors({ exposedHeaders: ['Retry-After', 'RateLimit', 'RateLimit-Policy'] }));

// Security Headers
app.use(helmet());

// Health check endpoint (lightweight, unauthenticated, non-cached, no DB queries)
app.get('/health', (req, res) => {
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.status(200).json({
    status: 'ok',
    service: 'ruet-medical-backend'
  });
});

// HTTP Request Logging
app.use(morgan('dev', {
  stream: { write: (message) => logger.info(message.trim()) }
}));

// General API rate limiting (per signed-in session or per IP; auth routes have their own limiters)
app.use('/api', apiIpCeiling, apiLimiter);

app.use(express.json());

// Prevent browser caching for all API routes
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  next();
});

// Swagger UI
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

app.use('/api', routes);

app.get('/', (req, res) => {
  res.send('RUET Medical Backend is running securely');
});

// Global Error Handler must be the last middleware
app.use(errorHandler);

export default app;
