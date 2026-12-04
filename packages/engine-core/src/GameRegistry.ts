import type { Game } from './Game'

export type GameFactory<TGame extends Game<any, any, any, any> = Game<any, any, any, any>> = () => TGame

export class GameRegistry {
  private static readonly factories = new Map<string, GameFactory>()

  static register<TGame extends Game<any, any, any, any>>(
    gameId: string,
    factory: GameFactory<TGame>,
  ): void {
    this.factories.set(gameId, factory)
  }

  static create(gameId: string): Game<any, any, any, any> {
    const factory = this.factories.get(gameId)
    if (!factory) {
      throw new Error(`Unknown gameId "${gameId}". Registered games: ${[...this.factories.keys()].join(', ')}`)
    }
    return factory()
  }

  static list(): string[] {
    return [...this.factories.keys()]
  }
}
