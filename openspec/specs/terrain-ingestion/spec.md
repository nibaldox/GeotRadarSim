# Terrain Ingestion Specification

## Purpose

Handles DXF file parsing, DTM mesh generation, and synthetic terrain creation for the radar monitoring simulator.

## Requirements

### Requirement: DXF File Parsing

The system MUST parse DXF files containing 3D polylines and point entities, extracting vertex coordinates into a point cloud for terrain mesh generation.

#### Scenario: Valid DXF with 3D polylines

- GIVEN a DXF file containing 3D POLYLINE entities with elevation data
- WHEN the user uploads the file
- THEN the system extracts all vertex coordinates into a structured point cloud
- AND reports the bounding box dimensions and total point count

#### Scenario: DXF with no elevation data

- GIVEN a DXF file containing only 2D entities without Z values
- WHEN the user uploads the file
- THEN the system returns a validation error indicating missing elevation data

#### Scenario: Malformed DXF file

- GIVEN a corrupted or invalid DXF file
- WHEN the user attempts to upload
- THEN the system rejects the file with a descriptive parse error

### Requirement: DTM Mesh Generation

The system SHALL generate a triangulated Digital Terrain Model from the extracted point cloud using Delaunay triangulation.

#### Scenario: Dense point cloud input

- GIVEN a point cloud with sufficient density (>1000 points)
- WHEN DTM generation is triggered
- THEN the system produces a triangulated mesh within 3 seconds
- AND elevation accuracy is preserved within ±0.5m of source data

#### Scenario: Sparse point cloud input

- GIVEN a point cloud with fewer than 100 points
- WHEN DTM generation is triggered
- THEN the system warns about insufficient density and produces an interpolated mesh

### Requirement: STL Terrain Generation by Triangle Rasterization

The system MUST convert an STL file (ASCII or binary) into the regular elevation grid by rasterizing its triangles, using every facet of the file with no decimation or sampling. Each grid node SHALL take the elevation of the triangle that contains it in plan view, by linear (barycentric) interpolation; where several triangles cover a node, the highest elevation MUST win. A node that no triangle covers MUST have no data (NaN): the system MUST NOT extrapolate elevations outside the footprint of the triangles. Triangles that are vertical or degenerate in plan view are skipped, and the import MUST fail with an error when no node of the grid is covered. DXF input is not affected by this requirement.

#### Scenario: STL import covers the whole footprint

- GIVEN an STL whose triangles tile a 100 m × 100 m square with only two large triangles
- WHEN the user imports it at 1 m resolution
- THEN every one of the 101 × 101 grid nodes has the elevation interpolated from its triangle
- AND no node is left without data

#### Scenario: STL with overlapping triangles

- GIVEN an STL with two overlapping triangles at different elevations
- WHEN the file is imported
- THEN the nodes covered by both take the higher elevation, regardless of the order of the facets

#### Scenario: Nodes outside the footprint and large files

- GIVEN an STL with an irregular outline, or with more than 500,000 facets
- WHEN the file is imported
- THEN all facets are used, with no sampling
- AND the nodes outside the footprint have no data, without extrapolation
- AND the grid extent comes from the vertices of all the facets, the same extent the upload preview reports

### Requirement: Synthetic Terrain Generation

The system SHOULD provide procedural terrain generation for testing without real DXF data.

#### Scenario: Generate test pit terrain

- GIVEN the user requests synthetic terrain with approximate dimensions
- WHEN the generation runs
- THEN the system produces a bowl-shaped open pit terrain with configurable size, depth, and resolution
