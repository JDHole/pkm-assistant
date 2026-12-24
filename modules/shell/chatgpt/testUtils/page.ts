/** Mini DOM dla karty i okna logowania: drzewo, klasy, atrybuty i zdarzenia, których atrapa hosta nie ma. */
interface ElOptions { cls?: string; text?: string; value?: string; attr?: Record<string, string> }

export class PageEl {
    readonly tag: string;
    parent: PageEl | null = null;
    children: PageEl[] = [];
    className = '';
    text = '';
    value = '';
    disabled = false;
    isConnected = true;
    readonly attributes = new Map<string, string>();
    private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

    constructor(tag = 'div') { this.tag = tag; }

    createEl(tag: string, options: ElOptions = {}): PageEl {
        const child = new PageEl(tag);
        child.parent = this;
        child.className = options.cls ?? '';
        child.text = options.text ?? '';
        child.value = options.value ?? '';
        for (const [key, value] of Object.entries(options.attr ?? {})) child.attributes.set(key, value);
        this.children.push(child);
        return child;
    }
    createDiv(options?: ElOptions): PageEl { return this.createEl('div', options); }
    createSpan(options?: ElOptions): PageEl { return this.createEl('span', options); }
    empty(): void { this.children = []; this.text = ''; }
    setText(value: string): void { this.text = value; }
    setAttribute(key: string, value: string): void { this.attributes.set(key, value); }
    getAttribute(key: string): string | null { return this.attributes.get(key) ?? null; }
    addClass(...names: string[]): void { this.className = [this.className, ...names].filter(Boolean).join(' '); }
    get classList() {
        const has = (name: string) => this.className.split(' ').includes(name);
        return {
            contains: has,
            toggle: (name: string, on: boolean) => { this.className = [...this.className.split(' ').filter(item => item && item !== name), ...(on ? [name] : [])].join(' '); },
        };
    }
    addEventListener(type: string, run: (event: unknown) => void): void { this.listeners.set(type, [...this.listeners.get(type) ?? [], run]); }
    fire(type: string, event: unknown = {}): void { for (const run of this.listeners.get(type) ?? []) run(event); }
    focus(): void { /* fokus sprawdza prawdziwy Obsidian */ }
    contains(other: unknown): boolean { return this === other || this.children.some(child => child.contains(other)); }
    get all(): PageEl[] { return this.children.flatMap(child => [child, ...child.all]); }
    querySelector(selector: string): PageEl | null { return this.all.find(el => el.classList.contains(selector.slice(1))) ?? null; }
    querySelectorAll(): PageEl[] { return this.all.filter(el => el.attributes.has('data-model')); }

    /** Cały widoczny tekst, po jednym kawałku na element. */
    get words(): string[] { return this.all.map(el => el.text).filter(Boolean); }
    get buttons(): string[] { return this.all.filter(el => el.tag === 'button').map(el => el.text).filter(Boolean); }
    click(text: string): void {
        const button = this.all.find(el => el.tag === 'button' && !el.disabled && (el.text === text || el.getAttribute('aria-label') === text));
        if (!button) throw new Error(`Nie ma guzika "${text}". Są: ${this.buttons.join(', ')}`);
        button.fire('click');
    }
    type(value: string): void {
        const field = this.all.find(el => el.tag === 'input')!;
        field.value = value;
        field.fire('input');
    }
}
