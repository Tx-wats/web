import { vi } from 'vitest'
import { StrKey } from '@stellar/stellar-sdk'
import {
  isValidContractId,
  normalizeContractId,
  nonContractAddressHint,
  contractExists,
  mapFreighterNetwork,
  validateWebhookUrl,
  getSorobanRpcUrl,
} from '@/lib/stellar'
import { FREIGHTER_NETWORK_BY_CHAIN, CHAIN_BY_FREIGHTER_NETWORK } from '@/lib/freighter'

describe('getSorobanRpcUrl', () => {
  const originalEnv = process.env

  afterEach(() => {
    process.env = originalEnv
  })

  it('uses the configured mainnet RPC URL from the environment', () => {
    process.env = {
      ...originalEnv,
      NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET: 'https://rpc.example.com/mainnet',
    }
    expect(getSorobanRpcUrl('mainnet')).toBe('https://rpc.example.com/mainnet')
  })

  it('falls back to the documented default when the env var is unset', () => {
    process.env = { ...originalEnv }
    delete process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET
    expect(getSorobanRpcUrl('mainnet')).toBe(
      'https://mainnet.stellar.validationcloud.io/v1/soroban/rpc'
    )
  })

  it('uses the testnet RPC URL from the environment when configured', () => {
    process.env = {
      ...originalEnv,
      NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET: 'https://rpc.example.com/testnet',
    }
    expect(getSorobanRpcUrl('testnet')).toBe('https://rpc.example.com/testnet')
  })
})

describe('isValidContractId', () => {
  it('accepts valid contract IDs', () => {
    expect(isValidContractId('CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR')).toBe(
      true
    )
    expect(isValidContractId('CCSHRYACRNVSLC5NP3V2DL6LGID57TQT2TJXVUVXBBZX6SED6N3F7X6J')).toBe(true)
  })

  it('rejects wrong prefix', () => {
    expect(isValidContractId('GBCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWXYZ2345')).toBe(
      false
    )
  })

  it('rejects wrong length', () => {
    expect(isValidContractId('CBCDEF')).toBe(false)
    expect(isValidContractId('CBCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWXYZ2345EXTRA')).toBe(
      false
    )
  })

  it('rejects lowercase input', () => {
    expect(isValidContractId('cbcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwxyz2345')).toBe(
      false
    )
  })

  it('rejects invalid characters', () => {
    expect(isValidContractId('CBCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWXYZ234!')).toBe(
      false
    )
  })

  it('rejects contract IDs with invalid checksum even if regex format matches', () => {
    // Matches /^C[A-Z2-7]{55}$/ but fails CRC16 checksum
    expect(isValidContractId('CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYQ')).toBe(
      false
    )
  })
})

describe('mapFreighterNetwork', () => {
  it('maps PUBLIC and MAINNET to mainnet', () => {
    expect(mapFreighterNetwork('PUBLIC')).toBe('mainnet')
    expect(mapFreighterNetwork('public')).toBe('mainnet')
    expect(mapFreighterNetwork('MAINNET')).toBe('mainnet')
  })

  it('maps TESTNET to testnet', () => {
    expect(mapFreighterNetwork('TESTNET')).toBe('testnet')
    expect(mapFreighterNetwork('testnet')).toBe('testnet')
  })

  it('maps FUTURENET to futurenet', () => {
    expect(mapFreighterNetwork('FUTURENET')).toBe('futurenet')
    expect(mapFreighterNetwork('futurenet')).toBe('futurenet')
  })

  it('returns null for unknown or empty networks', () => {
    expect(mapFreighterNetwork(null)).toBeNull()
    expect(mapFreighterNetwork(undefined)).toBeNull()
    expect(mapFreighterNetwork('')).toBeNull()
    expect(mapFreighterNetwork('LOCALNET')).toBeNull()
  })
})

describe('consolidated Freighter network maps', () => {
  it('maps every app chain to its Freighter network id', () => {
    expect(FREIGHTER_NETWORK_BY_CHAIN.mainnet).toBe('PUBLIC')
    expect(FREIGHTER_NETWORK_BY_CHAIN.testnet).toBe('TESTNET')
    expect(FREIGHTER_NETWORK_BY_CHAIN.futurenet).toBe('FUTURENET')
  })

  it('maps every Freighter network id back to its app chain', () => {
    expect(CHAIN_BY_FREIGHTER_NETWORK.PUBLIC).toBe('mainnet')
    expect(CHAIN_BY_FREIGHTER_NETWORK.TESTNET).toBe('testnet')
    expect(CHAIN_BY_FREIGHTER_NETWORK.FUTURENET).toBe('futurenet')
  })

  it('is bidirectional for every network', () => {
    for (const [chain, freighterNetwork] of Object.entries(FREIGHTER_NETWORK_BY_CHAIN)) {
      expect(CHAIN_BY_FREIGHTER_NETWORK[freighterNetwork]).toBe(chain)
    }
    for (const [freighterNetwork, chain] of Object.entries(CHAIN_BY_FREIGHTER_NETWORK)) {
      expect(FREIGHTER_NETWORK_BY_CHAIN[chain]).toBe(freighterNetwork)
    }
  })

  it('agrees with mapFreighterNetwork for every Freighter network id', () => {
    for (const [freighterNetwork, chain] of Object.entries(CHAIN_BY_FREIGHTER_NETWORK)) {
      expect(mapFreighterNetwork(freighterNetwork)).toBe(chain)
      expect(mapFreighterNetwork(freighterNetwork.toLowerCase())).toBe(chain)
    }
  })
})

describe('normalizeContractId', () => {
  it('returns empty string when input is empty', () => {
    expect(normalizeContractId('')).toEqual({ contractId: '' })
  })

  it('trims leading and trailing whitespace and newlines', () => {
    expect(
      normalizeContractId('  \n CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR \n  ')
    ).toEqual({
      contractId: 'CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR',
    })
  })

  it('converts lowercase contract ID to uppercase', () => {
    expect(
      normalizeContractId('cdso4ggzh7kbuqykoiqdcmcfsryepovdux7z4ib5twntlt2gdrkdqoyr')
    ).toEqual({
      contractId: 'CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR',
    })
  })

  it('extracts contract ID and public network (maps to mainnet) from Stellar Expert explorer URL', () => {
    expect(
      normalizeContractId(
        'https://stellar.expert/explorer/public/contract/CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR'
      )
    ).toEqual({
      contractId: 'CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR',
      network: 'mainnet',
    })
  })

  it('extracts contract ID and testnet network from Stellar Expert explorer URL', () => {
    expect(
      normalizeContractId(
        'https://stellar.expert/explorer/testnet/contract/cdso4ggzh7kbuqykoiqdcmcfsryepovdux7z4ib5twntlt2gdrkdqoyr'
      )
    ).toEqual({
      contractId: 'CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR',
      network: 'testnet',
    })
  })

  it('extracts contract ID and futurenet network from Stellar Expert explorer URL', () => {
    expect(
      normalizeContractId(
        'https://stellar.expert/explorer/futurenet/contract/CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR'
      )
    ).toEqual({
      contractId: 'CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR',
      network: 'futurenet',
    })
  })

  it('extracts contract ID from relative path /contract/C...', () => {
    expect(
      normalizeContractId('/contract/CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR')
    ).toEqual({
      contractId: 'CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR',
    })
  })

  describe('other explorers', () => {
    const ID = StrKey.encodeContract(Buffer.alloc(32, 7))

    it.each([
      [`https://stellarchain.io/contracts/${ID}`, 'mainnet'],
      [`https://testnet.stellarchain.io/contracts/${ID}`, 'testnet'],
      [`https://futurenet.stellarchain.io/contracts/${ID.toLowerCase()}`, 'futurenet'],
      [
        `https://lab.stellar.org/smart-contracts/contract-explorer?$=network$id=testnet&label=Testnet;&smartContracts$explorer$contractId=${ID};;`,
        'testnet',
      ],
      [
        `https://lab.stellar.org/smart-contracts/contract-explorer?$=network$id=mainnet&label=Mainnet;&smartContracts$explorer$contractId=${ID};;`,
        'mainnet',
      ],
      [`https://stellar.expert/explorer/testnet/contract/${ID}?tab=storage`, 'testnet'],
    ])('extracts the contract and network from %s', (url, network) => {
      expect(normalizeContractId(url)).toEqual({ contractId: ID, network })
    })

    it('extracts the contract without guessing a network when the URL has none', () => {
      expect(normalizeContractId(`https://my-explorer.example/c/${ID}`)).toEqual({
        contractId: ID,
      })
    })
  })

  it('joins a StrKey that was split across lines', () => {
    const id = 'CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR'
    expect(normalizeContractId(`${id.slice(0, 28)}\n${id.slice(28)}`)).toEqual({
      contractId: id,
    })
  })

  it.each([
    'please watch my token contract',
    'C-ABC 123!',
    'https://example.com/not-a-contract',
  ])('leaves text that is not a URL with a contract or a StrKey untouched: %j', (input) => {
    expect(normalizeContractId(input)).toEqual({ contractId: input })
  })
})

describe('nonContractAddressHint', () => {
  it('explains that a G… address is an account, not a contract', () => {
    const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1))
    expect(nonContractAddressHint(account)).toMatch(/account address \(G…\), not a contract/)
    expect(nonContractAddressHint(` ${account} `)).toMatch(/account address \(G…\), not a contract/)
  })

  it('returns null for contract IDs and other input', () => {
    expect(nonContractAddressHint('CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR')).toBeNull()
    expect(nonContractAddressHint('not an address')).toBeNull()
  })
})

describe('contractExists', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns true when the contract is found on the network', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ result: { entries: [{ key: 'k' }] } }),
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      contractExists('CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR', 'mainnet')
    ).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalled()
  })

  it('returns false when the contract is not found', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ result: { entries: [] } }),
      })
    )

    await expect(
      contractExists('CDSO4GGZH7KBUQYKOIQDCMCFSRYEPOVDUX7Z4IB5TWNTLT2GDRKDQOYR', 'mainnet')
    ).resolves.toBe(false)
  })
})

describe('validateWebhookUrl', () => {
  it('accepts valid https URLs', () => {
    expect(validateWebhookUrl('https://example.com/webhook')).toBe(true)
  })

  it('rejects non-https and invalid URLs', () => {
    expect(validateWebhookUrl('http://example.com/webhook')).toBe(false)
    expect(validateWebhookUrl('not a url')).toBe(false)
  })
})
