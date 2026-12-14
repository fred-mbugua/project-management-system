// ══════════════════════════════════════════════════════════════════════
// Dashboard Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { DashboardService } from '../services/dashboard.service';
import { formatKES } from '../utils/taxCalculator';
import logger from '../utils/logger';

const dashboardLogger = logger.child('DashboardController');

export class DashboardController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = req.user;
      if (!user) {
        res.redirect('/auth/login');
        return;
      }

      if (user.role === 'SUPER_ADMIN') {
        const superData = await DashboardService.getSuperAdminDashboard();
        res.render('pages/dashboard/super-admin', {
          title: 'Platform overview',
          stats: superData.stats,
          recentTenants: superData.recentTenants,
        });
        return;
      }

      const tenantId = req.tenantId;
      if (!tenantId) {
        req.flash('error', 'No organization associated with this user.');
        res.redirect('/auth/login');
        return;
      }

      const tenantData = await DashboardService.getTenantDashboard(user, tenantId);

      res.render('pages/dashboard/index', {
        title: 'Dashboard',
        stats: tenantData.stats,
        recentProjects: tenantData.recentProjects,
        recentInvoices: tenantData.recentInvoices,
        recentTasks: tenantData.recentTasks,
        formatKES,
      });
    } catch (error) {
      dashboardLogger.error('Dashboard rendering error', { error: String(error) });
      next(error);
    }
  };
}

export default new DashboardController();
