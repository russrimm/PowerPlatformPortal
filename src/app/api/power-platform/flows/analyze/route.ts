/**
 * AI Flow Analysis API Route
 * 
 * Analyzes Power Automate flow definitions using AI (GitHub Models or Azure OpenAI)
 * to generate step-by-step explanations of what the flow does.
 * 
 * Endpoint: POST /api/power-platform/flows/analyze
 * 
 * Request body:
 * {
 *   "flowDefinition": { ... }, // The complete flow definition object
 *   "flowName": "Flow Name",
 *   "modelName": "gpt-4o" // Optional, defaults to gpt-4o
 * }
 * 
 * Response:
 * {
 *   "success": true,
 *   "analysis": "Step-by-step explanation...",
 *   "model": "gpt-4o"
 * }
 */

import { NextResponse, NextRequest } from 'next/server';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getCognitiveServicesTokenForUser } from '@/lib/graphClient'
import { AiEndpointError, assertAzureAiUrl, requireAzureAiEndpoint } from '@/lib/aiEndpoint'
import { formatFlowLintFindingsForPrompt, lintFlowDefinition } from '@/lib/power-platform/flowLinter'
import { toClientError } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { FlowAnalyzeBodySchema } from '@/lib/schemas/power-platform-writes'

export async function POST(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const parsedBody = FlowAnalyzeBodySchema.safeParse(await request.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    // Support both one-shot analysis (PDF export) and multi-turn chat mode
    const { flowDefinition, flowName, messages: chatMessages, userMessage, modelName: requestedModelName } = parsedBody.data
    // Prefer the env-configured deployment name; fall back to client-supplied or 'gpt-4o'
    const modelName = process.env.AZURE_AI_DEPLOYMENT || requestedModelName || 'gpt-4o'

    // Validate the destination before any Entra token is requested. There is no
    // default endpoint: unset means AI is not configured.
    let aiEndpoint: string
    try {
      aiEndpoint = requireAzureAiEndpoint()
    } catch (error) {
      if (error instanceof AiEndpointError) {
        return NextResponse.json(
          { success: false, error: error.message, code: error.code },
          { status: error.status }
        )
      }
      throw error
    }

    // Get Entra ID token
    let aiToken;
    try {
      aiToken = await getCognitiveServicesTokenForUser();
    } catch (error) {
      return toClientError(error, { fallback: "Failed to authenticate with Azure OpenAI", status: 500, extra: { success: false } });
    }

    // Parse the flow definition to extract key information
    let parsedDefinition;
    if (typeof flowDefinition === 'string') {
      try {
        parsedDefinition = JSON.parse(flowDefinition);
      } catch {
        parsedDefinition = flowDefinition;
      }
    } else {
      parsedDefinition = flowDefinition;
    }

    // Extract triggers and actions from the definition
    const definition = parsedDefinition?.properties?.definition || parsedDefinition?.definition || parsedDefinition;
    const triggers = definition?.triggers || {};
    const actions = definition?.actions || {};
    const lintResult = lintFlowDefinition(parsedDefinition)
    const lintSummary = formatFlowLintFindingsForPrompt(lintResult)

    // Build a structured summary of the flow
    const flowSummary = {
      name: flowName || 'Unknown Flow',
      triggers: Object.keys(triggers).map(key => ({
        name: key,
        type: triggers[key]?.type,
        ...triggers[key]
      })),
      actions: Object.keys(actions).map(key => ({
        name: key,
        type: actions[key]?.type,
        ...actions[key]
      }))
    };

    const systemPrompt = `You are an expert in Microsoft Power Automate and workflow automation. The user is viewing the following flow definition and may ask questions about it or request specific changes.

Flow Name: ${flowSummary.name}

Flow Definition (JSON):
${JSON.stringify(flowSummary, null, 2)}

Schema-aware lint results:
${lintSummary}

When providing guidance:
- Be specific — reference exact action names and step numbers as they appear in the flow
- For any change recommendation, give numbered step-by-step instructions as they would be carried out in the Power Automate designer
- When suggesting expressions, wrap them in the correct @{} or @expression syntax
- Flag any reliability, security, or performance issues you notice
- If the user asks to add something (error handling, approval, notification, etc.), provide the complete configuration to paste/apply`;

    // Determine messages array — multi-turn chat vs one-shot analysis
    let aiMessages: Array<{ role: string; content: string }>;
    if (userMessage || (chatMessages && Array.isArray(chatMessages) && chatMessages.length > 0)) {
      // Multi-turn chat mode: prepend system prompt, append new user message
      aiMessages = [
        { role: 'system', content: systemPrompt },
        ...(Array.isArray(chatMessages) ? chatMessages : []),
        ...(userMessage ? [{ role: 'user', content: userMessage }] : [])
      ];
    } else {
      // One-shot analysis mode (used by PDF export)
      const prompt = `Analyze this Power Automate flow and provide a clear, step-by-step explanation of what it does.

Please provide:
1. A brief summary of the flow's purpose
2. A step-by-step breakdown of what happens, including:
   - What triggers the flow
   - Each action in sequence
   - Any conditions or loops
   - What data is being processed
   - The expected outcome
3. Any reliability, security, or performance findings

Format your response in a clear, professional manner suitable for documentation.`;
      aiMessages = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt }
      ];
    }

    // Build the correct AI endpoint URL
    let aiUrl;
    const isFoundryAI = aiEndpoint.includes('services.ai.azure.com');
    const isCognitiveServices = aiEndpoint.includes('cognitiveservices.azure.com');

    if (isFoundryAI) {
      // Azure AI Foundry (services.ai.azure.com) requires /models/chat/completions
      const baseUrl = aiEndpoint.replace(/\/$/, '').split('?')[0]
        .replace(/\/models(\/chat\/completions)?$/, '')
        .replace(/\/chat\/completions$/, '');
      const apiVersion = aiEndpoint.includes('api-version=')
        ? aiEndpoint.split('api-version=')[1].split('&')[0]
        : '2024-05-01-preview';
      aiUrl = `${baseUrl}/models/chat/completions?api-version=${apiVersion}`;
    } else if (aiEndpoint.includes('/chat/completions') || aiEndpoint.includes('/openai/responses')) {
      aiUrl = aiEndpoint;
    } else if (isCognitiveServices) {
      const baseUrl = aiEndpoint.replace(/\/$/, '').split('?')[0];
      const apiVersion = aiEndpoint.includes('api-version=')
        ? aiEndpoint.split('api-version=')[1].split('&')[0]
        : '2025-04-01-preview';
      aiUrl = `${baseUrl}/openai/responses?api-version=${apiVersion}`;
    } else if (aiEndpoint.includes('openai.azure.com')) {
      const apiVersion = '2025-04-01-preview';
      aiUrl = `${aiEndpoint}/openai/deployments/${modelName}/chat/completions?api-version=${apiVersion}`;
    } else {
      aiUrl = `${aiEndpoint}/chat/completions`;
    }

    // console.log('[Flow Analyze API] Calling AI endpoint:', aiUrl);
    // console.log('[Flow Analyze API] Using model:', modelName);
    // console.log('[Flow Analyze API] Flow summary:', JSON.stringify(flowSummary, null, 2).substring(0, 500));

    // Prepare request body based on endpoint type
    const requestBody = isCognitiveServices ? {
      input: aiMessages,
      model: modelName,
      max_output_tokens: 2000
    } : {
      messages: aiMessages,
      model: modelName,
      max_completion_tokens: 2000,
      temperature: 0.7
    };

    // Call the AI API
    // The URL built from the endpoint must still be an Azure AI account URL, and a
    // redirect must never carry the token anywhere else.
    assertAzureAiUrl(aiUrl)
    const aiResponse = await fetch(aiUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${aiToken}`
      },
      body: JSON.stringify(requestBody)
    });

    if (!aiResponse.ok) {
      const errorText = await aiResponse.text();
      console.error('[Flow Analyze API] AI API error:', errorText);
      
      return NextResponse.json(
        { 
          success: false, 
          error: `AI API request failed: ${aiResponse.status} ${aiResponse.statusText}`,
          details: errorText
        },
        { status: aiResponse.status }
      );
    }

    const aiData = await aiResponse.json();

    const analysis = aiData.choices?.[0]?.message?.content || 'Analysis not available';

    return NextResponse.json({
      success: true,
      analysis,
      // In chat mode, return the assistant message so the client can append it to history
      assistantMessage: chatMessages ? { role: 'assistant', content: analysis } : undefined,
      model: modelName,
      usage: aiData.usage,
      lint: lintResult
    });

  } catch (error) {
    console.error('[Flow Analyze API] Error:', error);
    return toClientError(error, { fallback: "Failed to analyze flow", status: 500, extra: { success: false } });
  }
}
