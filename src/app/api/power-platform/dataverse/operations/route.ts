import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseOperationRequestSchema } from '@/lib/schemas/dataverseOperations'
import { logSensitiveAction } from '@/lib/securityAudit'
import { dataverseRequest } from '@/lib/upstream/dataverseRequest'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Dataverse Web API Operations Endpoint
 * 
 * Supports CRUD operations and more:
 * - POST: Create new records
 * - PATCH: Update existing records
 * - DELETE: Delete records
 * - POST (special): Associate/Disassociate records, Execute Actions
 * 
 * Docs: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-operations-web-api
 */

/**
 * POST /api/power-platform/dataverse/operations
 * Perform write operations on Dataverse
 */
export const POST = withRouteTemplate(async ({ request, session }) => {
    const parsed = DataverseOperationRequestSchema.safeParse(await request.json())
    if (!parsed.success) {
      return Response.json(
        { error: 'Invalid Dataverse operation request', issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const { operation, entitySet, id, data, property, value, navigationProperty, relatedEntitySet, relatedId, instanceUrl, select, expand, ifMatch, ifNoneMatch, prefer } = parsed.data
    const token = await getUserDataverseToken(instanceUrl)
    const baseUrl = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2`
    let url: string
    let method: string
    let requestBody: any = null
    const headers: Record<string, string> = {
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
      'Accept': 'application/json',
      'Content-Type': 'application/json',
    }

    switch (operation) {
      case 'create':
        // POST /api/data/v9.2/accounts
        url = `${baseUrl}/${entitySet}`
        method = 'POST'
        requestBody = data
        headers['Prefer'] = prefer || 'return=representation'
        break

      case 'retrieve':
        // GET /api/data/v9.2/accounts(guid)
        if (!id) {
          return Response.json({ error: 'Missing id for retrieve operation' }, { status: 400 })
        }
        url = `${baseUrl}/${entitySet}(${id})`
        if (select || expand) {
          const params = new URLSearchParams()
          if (select) params.set('$select', select)
          if (expand) params.set('$expand', expand)
          url += `?${params.toString()}`
        }
        method = 'GET'
        headers['Prefer'] = 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"'
        break

      case 'update':
        // PATCH /api/data/v9.2/accounts(guid)
        if (!id) {
          return Response.json({ error: 'Missing id for update operation' }, { status: 400 })
        }
        url = `${baseUrl}/${entitySet}(${id})`
        method = 'PATCH'
        requestBody = data
        if (ifMatch) {
          headers['If-Match'] = ifMatch
        }
        headers['Prefer'] = prefer || 'return=representation'
        break

      case 'upsert':
        // PATCH /api/data/v9.2/accounts(guid) with If-None-Match: *
        if (!id) {
          return Response.json({ error: 'Missing id for upsert operation' }, { status: 400 })
        }
        url = `${baseUrl}/${entitySet}(${id})`
        method = 'PATCH'
        requestBody = data
        headers['If-None-Match'] = ifNoneMatch || '*'
        headers['Prefer'] = prefer || 'return=representation'
        break

      case 'delete':
        // DELETE /api/data/v9.2/accounts(guid)
        if (!id) {
          return Response.json({ error: 'Missing id for delete operation' }, { status: 400 })
        }
        url = `${baseUrl}/${entitySet}(${id})`
        method = 'DELETE'
        if (ifMatch) {
          headers['If-Match'] = ifMatch
        }
        break

      case 'associate':
        // POST /api/data/v9.2/accounts(guid)/contact_customer_accounts/$ref
        if (!id || !navigationProperty || !relatedEntitySet || !relatedId) {
          return Response.json({ 
            error: 'Missing required fields for associate: id, navigationProperty, relatedEntitySet, relatedId' 
          }, { status: 400 })
        }
        url = `${baseUrl}/${entitySet}(${id})/${navigationProperty}/$ref`
        method = 'POST'
        requestBody = {
          '@odata.id': `${baseUrl}/${relatedEntitySet}(${relatedId})`
        }
        break

      case 'disassociate':
        // DELETE /api/data/v9.2/accounts(guid)/contact_customer_accounts(contactId)/$ref
        // or DELETE /api/data/v9.2/accounts(guid)/primarycontactid/$ref (for single-valued)
        if (!id || !navigationProperty) {
          return Response.json({ 
            error: 'Missing required fields for disassociate: id, navigationProperty' 
          }, { status: 400 })
        }
        
        // If relatedId is provided, it's a collection-valued navigation property
        if (relatedId) {
          url = `${baseUrl}/${entitySet}(${id})/${navigationProperty}(${relatedId})/$ref`
        } else {
          // Single-valued navigation property
          url = `${baseUrl}/${entitySet}(${id})/${navigationProperty}/$ref`
        }
        method = 'DELETE'
        break

      case 'updateProperty':
        // PUT /api/data/v9.2/accounts(guid)/propertyname
        if (!id || !property) {
          return Response.json({ 
            error: 'Missing required fields for updateProperty: id, property' 
          }, { status: 400 })
        }
        if (value === undefined) {
          return Response.json({ 
            error: 'Missing value for updateProperty operation' 
          }, { status: 400 })
        }
        url = `${baseUrl}/${entitySet}(${id})/${property}`
        method = 'PUT'
        requestBody = { value }
        break

      case 'retrieveProperty':
        // GET /api/data/v9.2/accounts(guid)/propertyname
        if (!id || !property) {
          return Response.json({ 
            error: 'Missing required fields for retrieveProperty: id, property' 
          }, { status: 400 })
        }
        url = `${baseUrl}/${entitySet}(${id})/${property}`
        method = 'GET'
        break

      default:
        return Response.json({ error: 'Invalid operation type' }, { status: 400 })
    }

    const result = await dataverseRequest(url, {
      method: method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      token,
      body: requestBody,
      headers,
    })

    if (!result.ok) {
      console.error('[Dataverse Operations] Error:', {
        operation,
        status: result.status,
      })
      await logSensitiveAction({
        request,
        session,
        operation: `dataverse.operation.${operation}`,
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: entitySet,
        targetId: id,
        details: {
          action: operation,
          upstreamStatus: result.status,
          changedFieldsCount: data ? Object.keys(data).length : undefined,
        },
      })

      return Response.json({
        error: 'Dataverse operation failed',
        operation,
        status: result.status,
        hint: result.error?.hint,
      }, { status: result.status })
    }

    await logSensitiveAction({
      request,
      session,
      operation: `dataverse.operation.${operation}`,
      service: 'power-platform',
      resultStatus: 'success',
      targetType: entitySet,
      targetId: id,
      details: {
        action: operation,
        upstreamStatus: result.status,
        changedFieldsCount: data ? Object.keys(data).length : undefined,
      },
    })

    // Success responses
    if (operation === 'delete' || operation === 'disassociate') {
      return Response.json({ 
        success: true, 
        operation,
        message: `${operation} completed successfully` 
      }, { status: 200 })
    }

    if (operation === 'create') {
      const responseData = result.data
      
      return Response.json({
        success: true,
        operation,
        id: null,
        data: responseData,
      }, { status: 201 })
    }

    return Response.json({
      success: true,
      operation,
      data: result.data ?? null
    }, { status: 200 })
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Dataverse operation failed',
})
