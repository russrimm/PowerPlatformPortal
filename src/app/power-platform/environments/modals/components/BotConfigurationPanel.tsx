'use client'

interface BotConfigurationPanelProps {
  configuration: string
}

export default function BotConfigurationPanel({ configuration }: BotConfigurationPanelProps) {
  let config: any
  try {
    config = JSON.parse(configuration)
  } catch {
    return null
  }

  return (
    <div className="rounded-lg border border-(--portal-standard-border)/70 bg-white/60 dark:bg-(--portal-standard-panel)/40 p-4">
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
            {config.$kind && (
              <div>
                <span className="font-semibold text-(--portal-standard-text)">
                  Configuration Type:
                </span>
                <span className="ml-2 text-(--portal-standard-text)">{config.$kind}</span>
              </div>
            )}
            {config.isAgentConnectable !== undefined && (
              <div>
                <span className="font-semibold text-(--portal-standard-text)">
                  Agent Connectable:
                </span>
                <span className="ml-2 text-(--portal-standard-text)">
                  {config.isAgentConnectable ? 'Yes' : 'No'}
                </span>
              </div>
            )}
            {config.defaultLocale && (
              <div>
                <span className="font-semibold text-(--portal-standard-text)">
                  Default Locale:
                </span>
                <span className="ml-2 text-(--portal-standard-text)">
                  {config.defaultLocale}
                </span>
              </div>
            )}
            {config.name && (
              <div>
                <span className="font-semibold text-(--portal-standard-text)">Config Name:</span>
                <span className="ml-2 text-(--portal-standard-text)">{config.name}</span>
              </div>
            )}
            {config.id && (
              <div>
                <span className="font-semibold text-(--portal-standard-text)">Config ID:</span>
                <span className="ml-2 font-mono text-xs text-(--portal-standard-text)">
                  {config.id}
                </span>
              </div>
            )}
          </div>

          {config.settings && (
            <div className="border-t border-(--portal-standard-border)/70 pt-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                {config.settings.GenerativeActionsEnabled !== undefined && (
                  <div>
                    <span className="font-semibold text-(--portal-standard-text)">
                      Generative Actions Enabled:
                    </span>
                    <span className="ml-2 text-(--portal-standard-text)">
                      {config.settings.GenerativeActionsEnabled ? 'Yes' : 'No'}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {config.gPTsettings && typeof config.gPTsettings === 'object' && (
            <div className="border-t border-(--portal-standard-border)/70 pt-3">
              <h5 className="font-semibold text-(--portal-standard-text) mb-2 text-sm">
                GPT Settings
              </h5>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                {Object.keys(config.gPTsettings).map((key) => {
                  const value = config.gPTsettings[key]
                  return (
                    <div
                      key={key}
                      className={key === 'defaultSchemaName' ? 'col-span-1 md:col-span-2' : ''}
                    >
                      <span className="font-semibold text-(--portal-standard-text)">
                        {key
                          .replace(/^\$/, '')
                          .replace(/([A-Z])/g, ' $1')
                          .trim()
                          .replace(/^./, (s) => s.toUpperCase())}
                        :
                      </span>
                      <span className="ml-2 text-(--portal-standard-text)">
                        <ConfigValue configKey={key} value={value} />
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {(config.aISettings || config.aiSettings) && (
            <div className="border-t border-(--portal-standard-border)/70 pt-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                {Object.keys(config.aISettings || config.aiSettings || {}).map((key) => {
                  const aiSettings = config.aISettings || config.aiSettings
                  const value = aiSettings[key]
                  return (
                    <div key={key}>
                      <span className="font-semibold text-(--portal-standard-text)">
                        {key
                          .replace(/^\$/, '')
                          .replace(/^is/, '')
                          .replace(/([A-Z])/g, ' $1')
                          .trim()
                          .replace(/^./, (s) => s.toUpperCase())}
                        :
                      </span>
                      <span className="ml-2 text-(--portal-standard-text)">
                        <ConfigValue configKey={key} value={value} />
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {config.recognizer && (
            <div className="border-t border-(--portal-standard-border)/70 pt-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                {config.recognizer.$kind && (
                  <div>
                    <span className="font-semibold text-(--portal-standard-text)">
                      Recognizer Kind:
                    </span>
                    <span className="ml-2 text-(--portal-standard-text)">
                      {config.recognizer.$kind}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {config.schema && (
            <div className="border-t border-(--portal-standard-border)/70 pt-3">
              <h5 className="font-semibold text-(--portal-standard-text) mb-2 text-sm">
                Schema
              </h5>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                {config.schema.sdk?.version && (
                  <div>
                    <span className="font-semibold text-(--portal-standard-text)">
                      SDK Version:
                    </span>
                    <span className="ml-2 text-(--portal-standard-text)">
                      {config.schema.sdk.version}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {(config.dialogs || config.triggers) && (
            <div className="border-t border-(--portal-standard-border)/70 pt-3">
              <h5 className="font-semibold text-(--portal-standard-text) mb-2 text-sm">
                Dialog Configuration
              </h5>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                {config.dialogs && Array.isArray(config.dialogs) && (
                  <div>
                    <span className="font-semibold text-(--portal-standard-text)">
                      Dialogs Count:
                    </span>
                    <span className="ml-2 text-(--portal-standard-text)">
                      {config.dialogs.length}
                    </span>
                  </div>
                )}
                {config.triggers && Array.isArray(config.triggers) && (
                  <div>
                    <span className="font-semibold text-(--portal-standard-text)">
                      Triggers Count:
                    </span>
                    <span className="ml-2 text-(--portal-standard-text)">
                      {config.triggers.length}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
    </div>
  )
}

function ConfigValue({ configKey, value }: { configKey: string; value: any }) {
  if (typeof value !== 'boolean') {
    if (value != null && typeof value === 'object') return <>{JSON.stringify(value)}</>
    if (value != null) return <>{String(value)}</>
    return <>N/A</>
  }

  const isWebBrowsing =
    configKey.toLowerCase().includes('web') &&
    (configKey.toLowerCase().includes('browsing') || configKey.toLowerCase().includes('search'))

  if (isWebBrowsing) {
    return (
      <span className="inline-flex items-center gap-2">
        <span
          className={`inline-block w-10 h-5 rounded-full relative transition-colors ${
            value ? 'bg-green-500' : 'bg-gray-400 dark:bg-(--portal-standard-border)/60'
          }`}
        >
          <span
            className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
              value ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </span>
        <span className="font-medium">{value ? 'Enabled' : 'Disabled'}</span>
      </span>
    )
  }

  return <>{value ? 'Yes' : 'No'}</>
}
