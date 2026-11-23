import type { NextRequest } from 'next/server'
// Power Platform Environment Variables API
// Fetches environment variable definitions and values from Dataverse
// GET /api/power-platform/environment-variables?instanceUrl=https://orgXXXX.api.crm.dynamics.com

import { getDataverseTokenForUser } from '@/lib/dataverseToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, generateCacheKey, scopeCacheKey } from '@/lib/cache'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

interface DataverseRouteError extends Error {
  status?: number
  details?: string
}

interface EnvironmentVariableDefinition {
  environmentvariabledefinitionid: string
  schemaname?: string
  displayname?: string
  type?: number
  defaultvalue?: string
  description?: string
  createdon?: string
  modifiedon?: string
  statecode?: number
  'statecode@OData.Community.Display.V1.FormattedValue'?: string
}

interface EnvironmentVariableValue {
  environmentvariablevalueid?: string
  value?: string
  createdon?: string
  modifiedon?: string
  _environmentvariabledefinitionid_value?: string
  EnvironmentVariableDefinitionId?: {
    environmentvariabledefinitionid?: string
    schemaname?: string
    displayname?: string
  }
}

interface DataverseListResponse<T> {
  value?: T[]
}

export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
    const noCache = searchParams.get('noCache') === 'true'

    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 });
    }

    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });
    }

    const normalizedInstanceUrl = instanceUrl.replace(/\/$/, '').toLowerCase()
    const userScope = (session?.user?.email || session?.user?.name || 'unknown').toLowerCase()
    const instanceTag = generateCacheKey('pp-env-vars-instance', { instanceUrl: normalizedInstanceUrl })
    const cacheKey = scopeCacheKey(generateCacheKey('pp-env-vars', {
      instanceUrl: normalizedInstanceUrl,
      user: userScope,
    }), session)

    const fetchEnvironmentVariables = async () => {
      const token = await getDataverseTokenForUser(normalizedInstanceUrl);
      if (!token) {
        throw new Error('Failed to acquire Dataverse token')
      }

      const baseUrl = `${normalizedInstanceUrl}/api/data/v9.2`;
      const headers = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-Version': '4.0',
        'OData-MaxVersion': '4.0',
        Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
      };

      // Fetch environment variable definitions
      const definitionsUrl = `${baseUrl}/environmentvariabledefinitions?$select=environmentvariabledefinitionid,schemaname,displayname,type,defaultvalue,description,createdon,modifiedon,statecode&$orderby=displayname asc`;
      
      const defRes = await fetch(definitionsUrl, { headers });
      if (!defRes.ok) {
        const error = await defRes.text();
        const err = new Error('Failed to fetch environment variable definitions') as DataverseRouteError
        err.status = defRes.status
        err.details = error
        throw err
      }

      const definitions = await defRes.json() as DataverseListResponse<EnvironmentVariableDefinition>;

      // Fetch all environment variable values
      const valuesUrl = `${baseUrl}/environmentvariablevalues?$select=environmentvariablevalueid,value,createdon,modifiedon&$expand=EnvironmentVariableDefinitionId($select=environmentvariabledefinitionid,schemaname,displayname)`;
      
      const valRes = await fetch(valuesUrl, { headers });
      if (!valRes.ok) {
        const error = await valRes.text();
        console.error('Failed to fetch environment variable values:', error);
        // If values fail, still return definitions
        return {
          definitions: definitions.value || [],
          values: [],
          count: definitions.value?.length || 0
        }
      }

      const values = await valRes.json() as DataverseListResponse<EnvironmentVariableValue>;

      // Map values to their definitions
      const valuesByDefinition = new Map<string, EnvironmentVariableValue>();
      (values.value || []).forEach((val: EnvironmentVariableValue) => {
        const defId = val._environmentvariabledefinitionid_value || 
                      val.EnvironmentVariableDefinitionId?.environmentvariabledefinitionid;
        if (defId) {
          valuesByDefinition.set(defId, val);
        }
      });

      // Combine definitions with their values
      const combined = (definitions.value || []).map((def: EnvironmentVariableDefinition) => {
        const value = valuesByDefinition.get(def.environmentvariabledefinitionid);
        
        // Map type code to readable name
        let typeName = 'Unknown';
        switch(def.type) {
          case 100000000: typeName = 'String'; break;
          case 100000001: typeName = 'Number'; break;
          case 100000002: typeName = 'Boolean'; break;
          case 100000003: typeName = 'JSON'; break;
          case 100000004: typeName = 'Data Source'; break;
          case 100000005: typeName = 'Secret'; break;
        }

        return {
          id: def.environmentvariabledefinitionid,
          schemaName: def.schemaname,
          displayName: def.displayname,
          type: typeName,
          typeCode: def.type,
          defaultValue: def.defaultvalue,
          currentValue: value?.value || null,
          valueId: value?.environmentvariablevalueid || null,
          description: def.description,
          statecode: def.statecode,
          stateFormatted: def['statecode@OData.Community.Display.V1.FormattedValue'],
          createdOn: def.createdon,
          modifiedOn: def.modifiedon,
          valueModifiedOn: value?.modifiedon || null,
          hasCurrentValue: !!value
        };
      });

      return {
        value: combined,
        count: combined.length,
        definitionsCount: definitions.value?.length || 0,
        valuesCount: values.value?.length || 0
      }
    }

    const data = noCache
      ? await fetchEnvironmentVariables()
      : await cache10min(cacheKey, fetchEnvironmentVariables, [
          'power-platform',
          'dataverse',
          'environment-variables',
          instanceTag,
        ])

    return Response.json(data, {
      headers: {
        'Cache-Control': 'private, max-age=600',
        'X-Cache': noCache ? 'BYPASS' : 'HIT',
      },
    })

  } catch (e) {
    return toClientError(e, {
      fallback: 'Failed to fetch environment variable definitions',
    })
  }
}
