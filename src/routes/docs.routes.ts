// ══════════════════════════════════════════════════════════════════════
// Help Centre (Documentation) Routes — public and indexable, except the
// restricted platform admin guides (404 unless signed in as a platform admin)
// ══════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import docsController, { docsAudience } from '../controllers/DocsController';
import { optionalAuth } from '../middleware/auth';

const router = Router();

// Public pages, but signed-in platform admins also see the restricted platform admin guides.
router.use(optionalAuth, docsAudience);

router.get('/', docsController.index);
router.get('/search', docsController.search);
router.get('/search-index.json', docsController.searchIndex);
router.get('/:category', docsController.category);
router.get('/:category/:article', docsController.article);

export default router;
