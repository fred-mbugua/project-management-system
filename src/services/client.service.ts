// ══════════════════════════════════════════════════════════════════════
// Client Management Service
// ══════════════════════════════════════════════════════════════════════

import { ClientModel } from '../models/client.model';
import { Client } from '../models/types';

export class ClientService {
  static async listClients(params: {
    isSuper: boolean;
    tenantId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    limit: number;
    offset: number;
  }) {
    const effectiveTenantId = params.tenantId && !params.isSuper ? params.tenantId : null;
    return ClientModel.findPaginatedWithCounts({
      tenantId: effectiveTenantId,
      search: params.search,
      startDate: params.startDate,
      endDate: params.endDate,
      limit: params.limit,
      offset: params.offset,
    });
  }

  static async createClient(
    tenantId: string,
    body: Record<string, any>
  ): Promise<{ success: boolean; error?: string; client?: Client }> {
    const { name, contactPerson, email, phone, address, city, country, kraPin, notes } = body;
    if (!name || !String(name).trim()) {
      return { success: false, error: 'Client/Company name is required.' };
    }

    const newClient = await ClientModel.create({
      tenantId,
      name: String(name).trim(),
      contactPerson: contactPerson?.trim() || null,
      email: email?.toLowerCase().trim() || null,
      phone: phone?.trim() || null,
      address: address?.trim() || null,
      city: city?.trim() || null,
      country: country?.trim() || 'Kenya',
      kraPin: kraPin?.toUpperCase().trim() || null,
      notes: notes?.trim() || null,
    });

    return { success: true, client: newClient };
  }

  static async getClient(id: string, tenantId: string | null, isSuper: boolean): Promise<Client | null> {
    return ClientModel.findById(id, isSuper ? null : tenantId);
  }

  static async updateClient(
    id: string,
    tenantId: string | null,
    isSuper: boolean,
    body: Record<string, any>
  ): Promise<{ success: boolean; error?: string; notFound?: boolean; redirectBack?: boolean; name?: string }> {
    const scopedTenantId = isSuper ? null : tenantId;
    const existingClient = await ClientModel.findById(id, scopedTenantId);
    if (!existingClient) {
      return { success: false, notFound: true, error: 'Client not found.' };
    }

    const { name, contactPerson, email, phone, address, city, country, kraPin, notes, isActive } = body;
    if (!name || !String(name).trim()) {
      return { success: false, redirectBack: true, error: 'Client/Company name is required.' };
    }

    if (email && String(email).trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
      return { success: false, redirectBack: true, error: 'Please provide a valid email address.' };
    }

    const updated = await ClientModel.update(id, scopedTenantId, {
      name: String(name).trim(),
      contactPerson: contactPerson ? String(contactPerson).trim() : null,
      email: email ? String(email).toLowerCase().trim() : null,
      phone: phone ? String(phone).trim() : null,
      address: address ? String(address).trim() : null,
      city: city ? String(city).trim() : null,
      country: country ? String(country).trim() : 'Kenya',
      kraPin: kraPin ? String(kraPin).toUpperCase().trim() : null,
      notes: notes ? String(notes).trim() : null,
      isActive:
        isActive !== undefined
          ? isActive === 'true' || isActive === true || isActive === '1'
          : existingClient.isActive,
    });

    if (!updated) {
      return { success: false, error: 'Failed to update client.' };
    }

    return { success: true, name: String(name).trim() };
  }

  static async toggleClientStatus(
    id: string,
    tenantId: string | null,
    isSuper: boolean
  ): Promise<{ success: boolean; notFound?: boolean; clientName?: string; newStatus?: boolean }> {
    const scopedTenantId = isSuper ? null : tenantId;
    const existingClient = await ClientModel.findById(id, scopedTenantId);
    if (!existingClient) {
      return { success: false, notFound: true };
    }

    const newStatus = await ClientModel.toggleActive(id, scopedTenantId);
    return { success: true, clientName: existingClient.name, newStatus };
  }
}

export default ClientService;
