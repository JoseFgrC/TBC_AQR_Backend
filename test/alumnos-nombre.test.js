import test from 'node:test';
import assert from 'node:assert/strict';
import { updateAlumnoSchema } from '../src/modules/alumnos/alumnos.schema.js';

// PUT /alumnos/:id: el nombre es opcional, pero si viene no puede quedar vacío.
test('PUT /alumnos/:id rechaza un nombre vacío o de puros espacios', () => {
	for (const nombre of ['', '   ']) {
		const result = updateAlumnoSchema({ nombre });
		assert.equal(result.ok, false, JSON.stringify(nombre));
		assert.equal(result.errors[0].field, 'nombre');
	}
	assert.equal(updateAlumnoSchema({ grado: '1A' }).ok, true);
	assert.equal(updateAlumnoSchema({ nombre: 'Ana López' }).ok, true);
});
