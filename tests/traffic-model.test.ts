import assert from 'node:assert/strict';
import test from 'node:test';
import { TrafficModel } from '../src/components/traffic-model.ts';

function random(seed: number) {
	return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
}

// Separating-axis check of the actual 12 x 6 vehicle bodies, including turns.
function overlaps(a: { x: number; y: number; angle: number }, b: { x: number; y: number; angle: number }) {
	const axes = [a.angle, a.angle + Math.PI / 2, b.angle, b.angle + Math.PI / 2];
	return axes.every(axis => {
		const radius = (angle: number) => 6 * Math.abs(Math.cos(angle - axis)) + 3 * Math.abs(Math.sin(angle - axis));
		const distance = Math.abs((b.x - a.x) * Math.cos(axis) + (b.y - a.y) * Math.sin(axis));
		return distance < radius(a.angle) + radius(b.angle) - 0.05;
	});
}

test('signal phases never allow both directions, and include clearance intervals', () => {
	const model = new TrafficModel(random(1));
	const cleared = new Set<number>();
	for (let time = 0; time < 32; time += 0.1) {
		model.time = time;
		for (const node of model.nodes.filter(node => !node.port)) {
			const incoming = model.lanes.filter(lane => lane.to === node.id);
			const green = incoming.filter(lane => model.isGreen(lane));
			const horizontal = (lane: typeof incoming[number]) => Math.abs(lane.start.y - lane.end.y) < 1;
			assert.ok(green.every(lane => horizontal(lane) === horizontal(green[0])));
			assert.ok(green.length <= 2);
			if (!green.length) cleared.add(node.id);
		}
	}
	assert.equal(cleared.size, 6, 'every junction has an all-red clearance interval');
});

for (const seed of [7, 42, 2026]) test(`20-minute traffic safety and progress, seed ${seed}`, () => {
	const model = new TrafficModel(random(seed));
	let stopped = false, turned = false, followed = false, lastArrived = 0, peakCars = 0, redWaitFrames = 0;
	for (let frame = 0; frame < 1200 * 30; frame++) {
		const previous = new Map(model.cars.map(car => [car.id, { reserved: car.reserved, lane: car.route[car.leg], distance: car.distance, green: model.isGreen(car.route[car.leg]) }]));
		model.step(1 / 30);
		assert.ok(model.cars.length <= 36);
		peakCars = Math.max(peakCars, model.cars.length);
		const poses = model.cars.map(car => model.pose(car));
		const reservations = model.cars.flatMap(car => car.reserved === undefined ? [] : [car.reserved]);
		assert.equal(new Set(reservations).size, reservations.length, 'only one vehicle may occupy each junction');
		for (let i = 0; i < model.cars.length; i++) {
			const car = model.cars[i], lane = car.route[car.leg], pose = poses[i];
			assert.ok(Number.isFinite(pose.x) && Number.isFinite(pose.y) && Number.isFinite(pose.angle));
			assert.ok(pose.x >= 20 && pose.x <= 620 && pose.y >= 25 && pose.y <= 395);
			if (car.speed < 0.1 && !car.crossing && !model.isGreen(lane)) stopped = true;
			if (car.crossing && Math.abs(Math.sin(2 * pose.angle)) > 0.3) turned = true;
			const prior = previous.get(car.id);
			if (car.reserved === lane.to && prior?.reserved === undefined) assert.ok(prior.green || model.isGreen(lane), 'entry reservation requires green');
			if (car.crossing) assert.equal(car.reserved, lane.to, 'crossing requires a junction reservation');
			if (prior && prior.reserved === undefined && !prior.green && !model.isGreen(lane) && prior.distance === lane.length) {
				assert.equal(car.distance, prior.distance, 'vehicle at a red stop line must remain stopped'); redWaitFrames++;
			}
			for (let j = i + 1; j < model.cars.length; j++) {
				const other = model.cars[j];
				assert.ok(!overlaps(pose, poses[j]), `overlap at ${model.time.toFixed(2)}: ${car.id}, ${other.id}`);
				if (!car.crossing && !other.crossing && lane.id === other.route[other.leg].id) {
					assert.ok(Math.abs(car.distance - other.distance) >= 19.99, 'following distance'); followed = true;
				}
			}
		}
		if (frame > 0 && frame % 3600 === 0) { assert.ok(model.arrived > lastArrived, 'network must keep delivering vehicles'); lastArrived = model.arrived; }
	}
	assert.ok(model.arrived > 200);
	assert.ok(stopped && turned && followed);
	assert.ok(peakCars >= 15);
	assert.ok(redWaitFrames > 100);
});

test('coarse and fine frame deltas keep simulation speed consistent', () => {
	const fine = new TrafficModel(random(18)), coarse = new TrafficModel(random(18));
	for (let i = 0; i < 18000; i++) fine.step(1 / 60);
	for (let i = 0; i < 3000; i++) coarse.step(0.1);
	assert.ok(Math.abs(fine.time - coarse.time) < 0.0001);
	assert.ok(Math.abs(fine.arrived - coarse.arrived) < 20);
});
