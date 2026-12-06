import { z } from 'zod';

// Configure Zod before creating any browser schemas. The static server disallows eval.
z.config({ jitless: true });
