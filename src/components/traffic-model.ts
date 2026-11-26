export type Point = { x: number; y: number };
type Junction = Point & { id: number; neighbors: number[]; port: boolean };
export type Lane = { id: string; from: number; to: number; start: Point; end: Point; length: number; angle: number };
type Crossing = { points: Point[]; lengths: number[]; length: number; node: number };
export type Car = { id: number; route: Lane[]; leg: number; distance: number; speed: number; color: number; crossing?: Crossing; reserved?: number };

const GAP = 20;
const SPEED = 29;
const direction = (a: Point, b: Point) => {
	const length = Math.hypot(b.x - a.x, b.y - a.y);
	return { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
};

export class TrafficModel {
	nodes: Junction[] = [];
	lanes: Lane[] = [];
	cars: Car[] = [];
	time = 0;
	arrived = 0;
	private nextId = 0;
	private spawnIn = 0;
	private occupied = new Map<number, number>();
	private random: () => number;

	constructor(random = Math.random) {
		this.random = random;
		for (const y of [140, 280]) for (const x of [140, 320, 500]) this.addNode(x, y);
		for (const [a, b] of [[0, 1], [1, 2], [3, 4], [4, 5], [0, 3], [1, 4], [2, 5]]) this.connect(a, b);
		for (const [x, y, to] of [[28, 140, 0], [28, 280, 3], [612, 140, 2], [612, 280, 5], [140, 36, 0], [320, 36, 1], [500, 36, 2], [140, 384, 3], [320, 384, 4], [500, 384, 5]]) {
			this.connect(this.addNode(x, y, true), to);
		}
	}

	private addNode(x: number, y: number, port = false) {
		const id = this.nodes.length;
		this.nodes.push({ id, x, y, port, neighbors: [] });
		return id;
	}

	private connect(a: number, b: number) {
		this.nodes[a].neighbors.push(b); this.nodes[b].neighbors.push(a);
		for (const [from, to] of [[a, b], [b, a]]) {
			const startNode = this.nodes[from], endNode = this.nodes[to];
			const d = direction(startNode, endNode);
			const start = { x: startNode.x + d.x * (startNode.port ? 0 : 23) - d.y * 7, y: startNode.y + d.y * (startNode.port ? 0 : 23) + d.x * 7 };
			const end = { x: endNode.x - d.x * (endNode.port ? 0 : 23) - d.y * 7, y: endNode.y - d.y * (endNode.port ? 0 : 23) + d.x * 7 };
			this.lanes.push({ id: `${from}-${to}`, from, to, start, end, length: Math.hypot(end.x - start.x, end.y - start.y), angle: Math.atan2(d.y, d.x) });
		}
	}

	// All-red intervals separate directions; an occupied junction always finishes clearing.
	isGreen(lane: Lane) {
		const phase = (this.time + lane.to * 2.3) % 16;
		return Math.abs(lane.start.y - lane.end.y) < 1 ? phase < 7 : phase >= 8 && phase < 15;
	}

	private route(from: number, to: number): Lane[] {
		const queue = [[from]];
		const seen = new Set([from]);
		while (queue.length) {
			const path = queue.shift()!;
			const last = path[path.length - 1];
			if (last === to) return path.slice(1).map((id, i) => this.lanes.find(lane => lane.from === path[i] && lane.to === id)!);
			const neighbors = [...this.nodes[last].neighbors];
			if (this.random() < 0.5) neighbors.reverse();
			for (const id of neighbors) {
				if (seen.has(id) || (this.nodes[id].port && id !== to)) continue;
				seen.add(id); queue.push([...path, id]);
			}
		}
		return [];
	}

	private laneRoom(lane: Lane, except: number) {
		let room = lane.length + GAP;
		for (const other of this.cars) {
			if (other.id === except) continue;
			if (!other.crossing && other.route[other.leg].id === lane.id) room = Math.min(room, other.distance);
			// Reserve the receiving lane before entering a junction.
			if (other.reserved === other.route[other.leg].to && other.route[other.leg + 1]?.id === lane.id) return 0;
		}
		return room;
	}

	private spawn() {
		if (this.cars.length >= 36) return;
		const ports = this.nodes.filter(node => node.port);
		const from = ports[Math.floor(this.random() * ports.length)].id;
		const destinations = ports.filter(node => node.id !== from);
		const to = destinations[Math.floor(this.random() * destinations.length)].id;
		const route = this.route(from, to);
		if (!route.length || this.laneRoom(route[0], -1) < GAP * 1.5) return;
		this.cars.push({ id: this.nextId++, route, leg: 0, distance: 0, speed: 15, color: Math.floor(this.random() * 5) });
	}

	private crossing(a: Lane, b: Lane): Crossing {
		const d1 = direction(a.start, a.end), d2 = direction(b.start, b.end);
		const p0 = a.end, p3 = b.start;
		const p1 = { x: p0.x + d1.x * 23, y: p0.y + d1.y * 23 };
		const p2 = { x: p3.x - d2.x * 23, y: p3.y - d2.y * 23 };
		const points: Point[] = [], lengths = [0];
		for (let i = 0; i <= 32; i++) {
			const t = i / 32, u = 1 - t;
			points.push({ x: u ** 3 * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t ** 3 * p3.x, y: u ** 3 * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t ** 3 * p3.y });
			if (i) lengths.push(lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
		}
		return { points, lengths, length: lengths[32], node: a.to };
	}

	step(dt: number) {
		// Bounded substeps also make accelerated, headless verification deterministic.
		while (dt > 0.000001) {
			const slice = Math.min(dt, 1 / 30);
			this.advance(slice); dt -= slice;
		}
	}

	private advance(dt: number) {
		this.time += dt; this.spawnIn -= dt;
		if (this.spawnIn <= 0) {
			this.spawn();
			this.spawnIn = 0.7 + (1 + Math.sin(this.time / 24)) * 0.9 + this.random() * 0.6;
		}
		for (const car of this.cars) {
			const lane = car.route[car.leg];
			if (car.reserved !== undefined && !car.crossing && lane.from === car.reserved && car.distance >= 9) {
				this.occupied.delete(car.reserved); car.reserved = undefined;
			}
			let room = Infinity;
			if (!car.crossing) {
				for (const other of this.cars) {
					if (other.id !== car.id && !other.crossing && other.route[other.leg].id === lane.id && other.distance > car.distance) room = Math.min(room, other.distance - car.distance - GAP);
					if (other.crossing && other.route[other.leg].id === lane.id) room = Math.min(room, lane.length - car.distance - GAP);
				}
				const next = car.route[car.leg + 1];
				if (next && car.reserved !== lane.to) {
					if (lane.length - car.distance < 12 && this.isGreen(lane) && !this.occupied.has(lane.to) && this.laneRoom(next, car.id) >= GAP * 1.5) {
						this.occupied.set(lane.to, car.id); car.reserved = lane.to;
					} else room = Math.min(room, lane.length - car.distance);
				}
			}
			const desired = Math.min(car.crossing ? 23 : SPEED, Math.sqrt(2 * 30 * Math.max(0, room)));
			car.speed = Math.max(0, Math.min(desired, car.speed + 18 * dt));
			car.distance += Math.min(car.speed * dt, Math.max(0, room));
			if (car.crossing) {
				if (car.distance >= car.crossing.length) { car.distance -= car.crossing.length; car.crossing = undefined; car.leg++; }
			} else if (car.distance >= lane.length) {
				const next = car.route[car.leg + 1];
				if (next && car.reserved === lane.to) { car.distance -= lane.length; car.crossing = this.crossing(lane, next); }
			}
		}
		this.cars = this.cars.filter(car => {
			const finished = !car.crossing && car.leg === car.route.length - 1 && car.distance >= car.route[car.leg].length;
			if (finished) { this.arrived++; if (car.reserved !== undefined) this.occupied.delete(car.reserved); }
			return !finished;
		});
	}

	pose(car: Car) {
		if (car.crossing) {
			const { points, lengths } = car.crossing;
			let i = 1;
			while (i < lengths.length - 1 && lengths[i] < car.distance) i++;
			const t = (car.distance - lengths[i - 1]) / (lengths[i] - lengths[i - 1]);
			const a = points[i - 1], b = points[i];
			return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle: Math.atan2(b.y - a.y, b.x - a.x) };
		}
		const lane = car.route[car.leg];
		return { x: lane.start.x + Math.cos(lane.angle) * car.distance, y: lane.start.y + Math.sin(lane.angle) * car.distance, angle: lane.angle };
	}
}
