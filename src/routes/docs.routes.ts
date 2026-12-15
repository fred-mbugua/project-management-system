// ══════════════════════════════════════════════════════════════════════
// Help Centre (Documentation) Routes — public and indexable
// ══════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import docsController from '../controllers/DocsController';

const router = Router();

router.get('/', docsController.index);
router.get('/search', docsController.search);
router.get('/search-index.json', docsController.searchIndex);
router.get('/:category', docsController.category);
router.get('/:category/:article', docsController.article);

export default router;
