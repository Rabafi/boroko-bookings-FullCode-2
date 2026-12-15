import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryRouter } from 'react-router'
import SeoMeta from '../components/SeoMeta.jsx'

describe('SeoMeta JSON-LD insertion', () => {
  afterEach(() => {
    cleanup()
    delete window.__LODGE_SCHEMA__
    document.getElementById('tsa-bonno-jsonld-schema')?.remove()
  })

  it('creates and populates the JSON-LD script on first insertion', async () => {
    const schema = {
      '@context': 'https://schema.org',
      '@type': 'LodgingBusiness',
      name: 'First Insert Lodge',
      telephone: null,
      email: null,
      url: null,
      address: {
        '@type': 'PostalAddress',
        addressLocality: null,
        addressCountry: null
      }
    }
    window.__LODGE_SCHEMA__ = schema

    render(
      <MemoryRouter>
        <SeoMeta title="First Insert Lodge" />
      </MemoryRouter>
    )

    await waitFor(() => {
      const script = document.getElementById('tsa-bonno-jsonld-schema')
      expect(script).toBeInstanceOf(HTMLScriptElement)
      expect(script.type).toBe('application/ld+json')
      expect(script.textContent).toBe(JSON.stringify(schema))
    })
  })
})
