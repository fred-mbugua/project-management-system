// ══════════════════════════════════════════════════════════════════════
// Expense Routes
// ══════════════════════════════════════════════════════════════════════

import { Router } from 'express';
import expenseController from '../controllers/ExpenseController';
import { requireAuth } from '../middleware/auth';
import { resolveTenant } from '../middleware/tenant';
import { requireModuleAccess } from '../middleware/rbac';

const router = Router();

router.use(requireAuth, resolveTenant);

router.get('/', requireModuleAccess('expenses', 'view'), expenseController.index);
router.post('/new', requireModuleAccess('expenses', 'manage'), expenseController.create);
// Used by the new-quotation form, so it follows quotation rights rather than expense rights.
router.get('/quotable', requireModuleAccess('quotations', 'manage'), expenseController.quotable);

router.get('/plans/:id/edit', requireModuleAccess('expenses', 'manage'), expenseController.showEditPlan);
router.post('/plans/:id/edit', requireModuleAccess('expenses', 'manage'), expenseController.updatePlan);
router.post('/plans/:id/end', requireModuleAccess('expenses', 'manage'), expenseController.endPlan);
router.post('/plans/:id/delete', requireModuleAccess('expenses', 'manage'), expenseController.deletePlan);

router.get('/:id/edit', requireModuleAccess('expenses', 'manage'), expenseController.showEdit);
router.post('/:id/edit', requireModuleAccess('expenses', 'manage'), expenseController.update);
router.post('/:id/paid', requireModuleAccess('expenses', 'manage'), expenseController.markPaid);
router.post('/:id/delete', requireModuleAccess('expenses', 'manage'), expenseController.delete);

export default router;
