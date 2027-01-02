use super::cell_state::*;
use super::*;

fn open_radar(max_range_m: f64) -> LosRadarParams {
    LosRadarParams {
        min_range_m: 0.0,
        max_range_m,
        elevation_min_deg: -90.0,
        elevation_max_deg: 90.0,
        azimuth_range_deg: None,
    }
}

fn view(values: &[f64], rows: u32, cols: u32) -> GridView<'_> {
    GridView {
        values,
        rows,
        cols,
        min_x: 0.0,
        min_y: 0.0,
        resolution: 1.0,
    }
}

fn run(grid: &GridView<'_>, pos: [f64; 3], radar: &LosRadarParams) -> Result<LosBuffers, LosError> {
    compute_los(grid, pos, radar, &mut || false)
}

fn at(buffers: &LosBuffers, cols: usize, row: usize, col: usize) -> u8 {
    buffers.cell_states[row * cols + col]
}

#[test]
fn every_validation_error_has_its_code_and_ts_message() {
    let radar = open_radar(100.0);
    let four = [0.0; 4];
    let cases: Vec<(GridView<'_>, [f64; 3], LosRadarParams, LosError)> = vec![
        (view(&[], 0, 2), [0.0; 3], radar, LosError::EmptyGrid),
        (view(&[], 2, 0), [0.0; 3], radar, LosError::EmptyGrid),
        (
            view(&[], 16_385, 2),
            [0.0; 3],
            radar,
            LosError::GridDimensionLimit,
        ),
        (
            view(&[], 2, 16_385),
            [0.0; 3],
            radar,
            LosError::GridDimensionLimit,
        ),
        (
            view(&[], u32::MAX, u32::MAX),
            [0.0; 3],
            radar,
            LosError::GridDimensionLimit,
        ),
        (
            view(&[], 1_001, 1_000),
            [0.0; 3],
            radar,
            LosError::GridCellLimit,
        ),
        (
            view(&[0.0; 3], 2, 2),
            [0.0; 3],
            radar,
            LosError::GridNotRectangular,
        ),
        (
            view(&[0.0; 5], 2, 2),
            [0.0; 3],
            radar,
            LosError::GridNotRectangular,
        ),
        (
            GridView {
                resolution: f64::NAN,
                ..view(&four, 2, 2)
            },
            [0.0; 3],
            radar,
            LosError::InvalidResolution,
        ),
        (
            GridView {
                resolution: 0.0,
                ..view(&four, 2, 2)
            },
            [0.0; 3],
            radar,
            LosError::InvalidResolution,
        ),
        (
            GridView {
                resolution: -1.0,
                ..view(&four, 2, 2)
            },
            [0.0; 3],
            radar,
            LosError::InvalidResolution,
        ),
        (
            GridView {
                resolution: f64::INFINITY,
                ..view(&four, 2, 2)
            },
            [0.0; 3],
            radar,
            LosError::InvalidResolution,
        ),
        (
            GridView {
                resolution: 1e-200,
                ..view(&four, 2, 2)
            },
            [0.0; 3],
            radar,
            LosError::ResolutionAreaUnrepresentable,
        ),
        (
            GridView {
                resolution: 1e200,
                ..view(&four, 2, 2)
            },
            [0.0; 3],
            radar,
            LosError::ResolutionAreaUnrepresentable,
        ),
        (
            GridView {
                resolution: 1e154,
                ..view(&four, 2, 2)
            },
            [0.0; 3],
            radar,
            LosError::TotalAreaNotFinite,
        ),
        (
            GridView {
                min_x: f64::NAN,
                ..view(&four, 2, 2)
            },
            [0.0; 3],
            radar,
            LosError::NonFinitePosition,
        ),
        (
            GridView {
                min_y: f64::INFINITY,
                ..view(&four, 2, 2)
            },
            [0.0; 3],
            radar,
            LosError::NonFinitePosition,
        ),
        (
            view(&four, 2, 2),
            [f64::NAN, 0.0, 0.0],
            radar,
            LosError::NonFinitePosition,
        ),
        (
            view(&four, 2, 2),
            [0.0, f64::INFINITY, 0.0],
            radar,
            LosError::NonFinitePosition,
        ),
        (
            view(&four, 2, 2),
            [0.0, 0.0, f64::NEG_INFINITY],
            radar,
            LosError::NonFinitePosition,
        ),
        (
            view(&four, 2, 2),
            [0.0; 3],
            LosRadarParams {
                min_range_m: f64::NAN,
                ..radar
            },
            LosError::InvalidRangeLimits,
        ),
        (
            view(&four, 2, 2),
            [0.0; 3],
            LosRadarParams {
                min_range_m: -1.0,
                ..radar
            },
            LosError::InvalidRangeLimits,
        ),
        (
            view(&four, 2, 2),
            [0.0; 3],
            LosRadarParams {
                min_range_m: 101.0,
                ..radar
            },
            LosError::InvalidRangeLimits,
        ),
        (
            view(&four, 2, 2),
            [0.0; 3],
            LosRadarParams {
                max_range_m: f64::INFINITY,
                ..radar
            },
            LosError::InvalidRangeLimits,
        ),
        (
            view(&four, 2, 2),
            [0.0; 3],
            LosRadarParams {
                elevation_min_deg: -90.5,
                ..radar
            },
            LosError::InvalidElevationLimits,
        ),
        (
            view(&four, 2, 2),
            [0.0; 3],
            LosRadarParams {
                elevation_max_deg: 90.5,
                ..radar
            },
            LosError::InvalidElevationLimits,
        ),
        (
            view(&four, 2, 2),
            [0.0; 3],
            LosRadarParams {
                elevation_min_deg: 10.0,
                elevation_max_deg: 5.0,
                ..radar
            },
            LosError::InvalidElevationLimits,
        ),
        (
            view(&four, 2, 2),
            [0.0; 3],
            LosRadarParams {
                elevation_max_deg: f64::NAN,
                ..radar
            },
            LosError::InvalidElevationLimits,
        ),
    ];
    for (grid, pos, radar, expected) in cases {
        assert_eq!(
            run(&grid, pos, &radar),
            Err(expected),
            "{grid:?} {pos:?} {radar:?}"
        );
        assert_eq!(validate_los_input(&grid, pos, &radar), Err(expected));
    }
    // Equal min/max range and exact elevation bounds are valid.
    let valid = LosRadarParams {
        min_range_m: 5.0,
        max_range_m: 5.0,
        elevation_min_deg: -90.0,
        elevation_max_deg: 90.0,
        azimuth_range_deg: None,
    };
    assert_eq!(
        validate_los_input(&view(&four, 2, 2), [0.0; 3], &valid),
        Ok(4)
    );
    // Limits at exactly 16,384 nodes per axis and 1,000,000 cells are accepted by shape.
    assert_eq!(
        validate_los_input(&view(&[], 16_384, 61), [0.0; 3], &valid),
        Err(LosError::GridNotRectangular)
    );
    assert_eq!(
        validate_los_input(&view(&[], 1_000, 1_000), [0.0; 3], &valid),
        Err(LosError::GridNotRectangular)
    );
}

#[test]
fn error_codes_and_messages_are_stable() {
    let expected = [
        (
            LosError::EmptyGrid,
            "LOS_EMPTY_GRID",
            "LOS grid must be non-empty and rectangular",
            false,
        ),
        (
            LosError::GridDimensionLimit,
            "LOS_GRID_DIMENSION_LIMIT",
            "LOS grid dimension exceeds the maximum of 16,384 nodes",
            true,
        ),
        (
            LosError::GridCellLimit,
            "LOS_GRID_CELL_LIMIT",
            "LOS grid exceeds the maximum size of 1,000,000 cells",
            true,
        ),
        (
            LosError::GridNotRectangular,
            "LOS_GRID_NOT_RECTANGULAR",
            "LOS grid must be rectangular",
            false,
        ),
        (
            LosError::InvalidResolution,
            "LOS_INVALID_RESOLUTION",
            "LOS resolution must be finite and positive",
            true,
        ),
        (
            LosError::ResolutionAreaUnrepresentable,
            "LOS_RESOLUTION_AREA_UNREPRESENTABLE",
            "LOS resolution squared must be finite and non-zero to represent cell area",
            true,
        ),
        (
            LosError::TotalAreaNotFinite,
            "LOS_TOTAL_AREA_NOT_FINITE",
            "LOS total grid area must be finite",
            true,
        ),
        (
            LosError::NonFinitePosition,
            "LOS_NON_FINITE_POSITION",
            "LOS bounds and radar position must be finite",
            true,
        ),
        (
            LosError::InvalidRangeLimits,
            "LOS_INVALID_RANGE_LIMITS",
            "LOS range limits must be finite, non-negative, and ordered",
            true,
        ),
        (
            LosError::InvalidElevationLimits,
            "LOS_INVALID_ELEVATION_LIMITS",
            "LOS elevation limits must be finite, within [-90, 90], and ordered",
            true,
        ),
        (
            LosError::DeadlineExceeded,
            "LOS_DEADLINE_EXCEEDED",
            "El cálculo de visibilidad LOS excedió el tiempo máximo de ejecución (120 segundos). \
             Reduzca el área del terreno, aumente la resolución o disminuya el alcance del radar \
             y vuelva a intentarlo.",
            true,
        ),
        (
            LosError::RayNonFiniteCoordinate,
            "LOS_RAY_NON_FINITE_COORDINATE",
            "LOS ray traversal left finite grid coordinates",
            true,
        ),
        (
            LosError::RayPrecisionStall,
            "LOS_RAY_PRECISION_STALL",
            "LOS ray traversal cannot advance at floating-point precision",
            true,
        ),
        (
            LosError::RayDidNotAdvance,
            "LOS_RAY_DID_NOT_ADVANCE",
            "LOS ray traversal did not advance to the next grid intersection",
            true,
        ),
    ];
    for (error, code, message, range_error) in expected {
        assert_eq!(error.code(), code);
        assert_eq!(error.ts_message(), message);
        assert_eq!(error.is_range_error(), range_error, "{code}");
    }
    assert!(deadline_exceeded_message(1_499.0).contains("(1 segundos)"));
    assert!(deadline_exceeded_message(1_500.0).contains("(2 segundos)"));
    assert!(deadline_exceeded_message(0.0).contains("(0 segundos)"));
    assert!(deadline_exceeded_message(-0.0).contains("(0 segundos)"));
    assert!(deadline_exceeded_message(MAX_DEADLINE_MS).contains("(9007199254741 segundos)"));
}

#[test]
fn flat_plane_is_visible_with_exact_incidence_and_vertical_projection() {
    let values = [0.0; 25];
    let grid = view(&values, 5, 5);
    let out = run(&grid, [2.0, 2.0, 10.0], &open_radar(100.0)).unwrap();
    assert!(out.cell_states.iter().all(|&s| s == VISIBLE));
    for r in 0..5 {
        for c in 0..5 {
            let (dx, dy, dz) = (c as f64 - 2.0, r as f64 - 2.0, -10.0_f64);
            let d = (dx * dx + dy * dy + dz * dz).sqrt();
            let idx = r * 5 + c;
            assert_eq!(
                out.quality[idx].to_bits(),
                ((10.0 / d) as f32).to_bits(),
                "q {r},{c}"
            );
            // Flat terrain: downward-vertical fallback, |uz * -1|.
            assert_eq!(
                out.projection[idx].to_bits(),
                ((10.0 / d) as f32).to_bits(),
                "p {r},{c}"
            );
        }
    }
    // Radar directly above a node: vertical ray, incidence 1.
    assert_eq!(out.quality[12], 1.0);
    assert_eq!(out.projection[12], 1.0);
}

#[test]
fn ridge_casts_shadow_on_grid_line_rays_and_beyond() {
    let (rows, cols) = (3, 7);
    let mut values = vec![0.0; rows * cols];
    for r in 0..rows {
        values[r * cols + 3] = 50.0;
    }
    let grid = view(&values, rows as u32, cols as u32);
    let out = run(&grid, [0.0, 1.0, 5.0], &open_radar(100.0)).unwrap();
    for r in 0..rows {
        for c in 4..cols {
            assert_eq!(at(&out, cols, r, c), SHADOW, "{r},{c}");
            assert_eq!(out.quality[r * cols + c], -1.0);
            assert!(out.projection[r * cols + c].is_nan());
        }
    }
    // Along the y = 1 grid line, before the ridge.
    assert_eq!(at(&out, cols, 1, 1), VISIBLE);
    assert_eq!(at(&out, cols, 1, 2), VISIBLE);
}

#[test]
fn nan_holes_follow_unknown_ray_and_nodata_rules() {
    let (rows, cols) = (3, 6);
    let mut values = vec![0.0; rows * cols];
    values[cols + 2] = f64::NAN;
    let grid = view(&values, rows as u32, cols as u32);
    let out = run(&grid, [0.0, 1.0, 5.0], &open_radar(100.0)).unwrap();
    assert_eq!(at(&out, cols, 1, 2), NODATA);
    assert_eq!(at(&out, cols, 1, 5), UNKNOWN_RAY);
    assert_eq!(at(&out, cols, 0, 5), UNKNOWN_RAY);
    assert_eq!(out.quality[cols + 5], -1.0);
    assert!(out.projection[cols + 5].is_nan());
    // A hole beyond the target does not matter; one-sided gradient keeps an index.
    assert_eq!(at(&out, cols, 1, 1), VISIBLE);
    assert!(out.quality[cols + 1].is_finite());
}

#[test]
fn visible_cell_without_finite_gradient_has_nan_quality() {
    // Central difference overflows to Infinity, so terrainGradientAt returns null.
    let values = [0.0, 0.0, 0.0, -1e308, 0.0, 1e308, 0.0, 0.0, 0.0];
    let grid = view(&values, 3, 3);
    let out = run(&grid, [1.0, 1.0, 10.0], &open_radar(0.5)).unwrap();
    assert_eq!(out.cell_states[4], VISIBLE);
    assert!(out.quality[4].is_nan());
    assert!(out.projection[4].is_nan());
    assert!(
        out.cell_states
            .iter()
            .enumerate()
            .all(|(i, &s)| i == 4 || s == OUT_OF_RANGE)
    );
}

#[test]
fn rays_on_the_mesh_diagonal_and_through_vertices() {
    // Anti-diagonal x + y = 2 lies exactly on shared triangle edges.
    let flat = [0.0; 9];
    let radar = open_radar(100.0);
    let out = run(&view(&flat, 3, 3), [0.0, 2.0, 1.0], &radar).unwrap();
    assert_eq!(out.cell_states[2], VISIBLE); // (row 0, col 2)
    let mut bump = flat;
    bump[4] = 5.0; // node (1, 1) on the diagonal
    let out = run(&view(&bump, 3, 3), [0.0, 2.0, 1.0], &radar).unwrap();
    assert_eq!(out.cell_states[2], SHADOW);
    // Main diagonal through vertices (1,1) and (2,2): x, y and x+y crossings coincide.
    let flat16 = [0.0; 16];
    let out = run(&view(&flat16, 4, 4), [0.0, 0.0, 1.0], &radar).unwrap();
    assert_eq!(out.cell_states[15], VISIBLE);
    let mut bump16 = flat16;
    bump16[5] = 5.0;
    let out = run(&view(&bump16, 4, 4), [0.0, 0.0, 1.0], &radar).unwrap();
    assert_eq!(out.cell_states[15], SHADOW);
}

#[test]
fn radar_on_border_and_outside_the_grid() {
    let flat = [0.0; 25];
    let radar = open_radar(100.0);
    let edge = run(&view(&flat, 5, 5), [0.0, 2.0, 3.0], &radar).unwrap();
    assert!(edge.cell_states.iter().all(|&s| s == VISIBLE));
    let outside = run(&view(&flat, 5, 5), [-5.0, 2.0, 3.0], &radar).unwrap();
    assert!(outside.cell_states.iter().all(|&s| s == VISIBLE));
    // Radar below the surface outside the grid: the clipped ray enters under the terrain,
    // except at column 0 where the clip degenerates to the target point itself.
    let raised = [10.0; 25];
    let below = run(&view(&raised, 5, 5), [-5.0, 2.0, 0.0], &radar).unwrap();
    for (idx, &state) in below.cell_states.iter().enumerate() {
        let expected = if idx % 5 == 0 { VISIBLE } else { SHADOW };
        assert_eq!(state, expected, "cell {idx}");
    }
}

#[test]
fn range_azimuth_and_elevation_limits_are_inclusive() {
    // 1×N grids validate but every ray is UNKNOWN_RAY (rows < 2), exposing the filters.
    let values: Vec<f64> = (0..11).map(f64::from).collect();
    let grid = view(&values, 1, 11);
    let radar = LosRadarParams {
        min_range_m: 2.0,
        max_range_m: 5.0,
        ..open_radar(5.0)
    };
    let out = run(&grid, [0.0, 0.0, 0.0], &radar).unwrap();
    assert_eq!(
        &out.cell_states[..7],
        &[
            OUT_OF_RANGE,
            OUT_OF_RANGE,
            UNKNOWN_RAY,
            UNKNOWN_RAY,
            UNKNOWN_RAY,
            UNKNOWN_RAY,
            OUT_OF_RANGE
        ]
    );

    let degrees = 180.0 / std::f64::consts::PI;
    let forty_five = crate::jsmath::fdlibm_atan2(1.0, 1.0) * degrees;
    let exact = LosRadarParams {
        elevation_min_deg: forty_five,
        elevation_max_deg: forty_five,
        ..open_radar(100.0)
    };
    let out = run(&grid, [0.0, 0.0, 0.0], &exact).unwrap();
    assert_eq!(out.cell_states[0], OUTSIDE_FOV); // atan2(0, 0) = 0°
    assert!(out.cell_states[1..].iter().all(|&s| s == UNKNOWN_RAY));
    let above = LosRadarParams {
        elevation_min_deg: next_up(forty_five),
        elevation_max_deg: 90.0,
        ..exact
    };
    let out = run(&grid, [0.0, 0.0, 0.0], &above).unwrap();
    assert!(out.cell_states.iter().all(|&s| s == OUTSIDE_FOV));

    // Azimuth atan2(dx, dy) in degrees: [az, az] admits exactly one cell, wrap-around admits others.
    let flat = vec![0.0; 3 * 3];
    let grid = view(&flat, 3, 3);
    let az = crate::jsmath::fdlibm_atan2(2.0, 1.0) * degrees;
    let sector = LosRadarParams {
        azimuth_range_deg: Some([az, az]),
        ..open_radar(100.0)
    };
    let out = run(&grid, [0.0, 0.0, 1.0], &sector).unwrap();
    let admitted: Vec<usize> = (0..9)
        .filter(|&i| out.cell_states[i] != OUTSIDE_FOV)
        .collect();
    assert_eq!(admitted, vec![5]); // (row 1, col 2)
    let wrap = LosRadarParams {
        azimuth_range_deg: Some([next_up(az), az]),
        ..sector
    };
    let out = run(&grid, [0.0, 0.0, 1.0], &wrap).unwrap();
    assert!((0..9).all(|i| out.cell_states[i] != OUTSIDE_FOV));
    let nan = LosRadarParams {
        azimuth_range_deg: Some([f64::NAN, f64::NAN]),
        ..sector
    };
    let out = run(&grid, [0.0, 0.0, 1.0], &nan).unwrap();
    assert!(out.cell_states.iter().all(|&s| s == OUTSIDE_FOV));
}

fn next_up(x: f64) -> f64 {
    f64::from_bits(x.to_bits() + 1)
}

#[test]
fn deadline_is_polled_per_row_and_every_1024_intervals() {
    // One finite node at the end of a 2000-node row: a single ~2000-interval ray.
    let cols = 2_000usize;
    let mut values = vec![f64::NAN; 2 * cols];
    values[cols - 1] = 0.0;
    let grid = view(&values, 2, cols as u32);
    let radar = open_radar(5_000.0);
    let mut calls = 0;
    let out = compute_los(&grid, [0.0, 0.0, 10.0], &radar, &mut || {
        calls += 1;
        false
    });
    assert!(out.is_ok());
    assert_eq!(calls, 3, "two rows plus one interval check");
    for abort_at in 1..=3 {
        let mut calls = 0;
        let out = compute_los(&grid, [0.0, 0.0, 10.0], &radar, &mut || {
            calls += 1;
            calls == abort_at
        });
        assert_eq!(out, Err(LosError::DeadlineExceeded), "abort at {abort_at}");
    }

    let mut calls = 0;
    let partition = compute_los_partition(&grid, [0.0, 0.0, 10.0], &radar, 1, 2, &mut || {
        calls += 1;
        calls == 2
    });
    assert_eq!(partition, Err(LosError::DeadlineExceeded));
    assert_eq!(calls, 2, "the partition aborts inside the long ray");
}

#[test]
fn interleaved_partitions_match_serial_analysis() {
    let rows = 11;
    let cols = 17;
    let cell_count = rows * cols;
    let mut values: Vec<f64> = (0..cell_count)
        .map(|i| {
            let (r, c) = (i / cols, i % cols);
            if c == 8 { 25.0 } else { (r + c) as f64 / 3.0 }
        })
        .collect();
    values[3 * cols + 5] = f64::NAN;
    values[4 * cols + 5] = f64::NAN;
    let grid = GridView {
        min_x: 10.0,
        min_y: -20.0,
        resolution: 2.0,
        ..view(&values, rows as u32, cols as u32)
    };
    let position = [14.0, -16.0, 9.0];
    let radar = open_radar(100.0);
    let serial = compute_los_analysis(&grid, position, &radar, &mut || false).unwrap();
    assert!(serial.summary.visible_count > 0);
    assert!(
        serial
            .summary
            .shadow_zone_cell_counts
            .iter()
            .any(|&n| n > 1)
    );

    for count in [1, 2, 3, cols, cols + 2, cell_count] {
        let mut merged_states = vec![u8::MAX; cell_count];
        for index in 0..count {
            let part = compute_los_partition(&grid, position, &radar, index, count, &mut || false)
                .unwrap();
            let plan = compute_plan_partition(&grid, position, &radar, index, count, &mut || false)
                .unwrap();
            let len = (cell_count - index).div_ceil(count);
            assert_eq!(plan.cell_states, part.buffers.cell_states);
            assert_eq!(plan.quality.len(), len);
            assert_eq!(plan.projection.len(), len);
            assert_eq!(part.buffers.cell_states.len(), len);
            assert_eq!(part.buffers.quality.len(), len);
            assert_eq!(part.buffers.projection.len(), len);
            assert_eq!(part.incidence.len(), len);
            for (local, global) in (index..cell_count).step_by(count).enumerate() {
                merged_states[global] = part.buffers.cell_states[local];
                assert_eq!(
                    plan.quality[local].to_bits(),
                    serial.buffers.quality[global].to_bits()
                );
                assert_eq!(
                    plan.projection[local].to_bits(),
                    serial.buffers.projection[global].to_bits()
                );
                assert_eq!(
                    part.buffers.quality[local].to_bits(),
                    serial.buffers.quality[global].to_bits(),
                );
                assert_eq!(
                    part.buffers.projection[local].to_bits(),
                    serial.buffers.projection[global].to_bits(),
                );
                assert_eq!(
                    part.incidence[local].to_bits(),
                    serial.incidence[global].to_bits()
                );
            }
        }
        assert_eq!(merged_states, serial.buffers.cell_states);
        let summary = crate::los_summary::summarize_los(
            &merged_states,
            grid.rows,
            grid.cols,
            grid.min_x,
            grid.min_y,
            grid.resolution,
            &mut || false,
        )
        .unwrap();
        assert_eq!(summary, serial.summary);
    }
}

#[test]
fn invalid_partition_does_not_start_tracing() {
    let grid = view(&[0.0; 6], 2, 3);
    let radar = open_radar(100.0);
    for (index, count) in [(0, 0), (2, 2), (0, 7), (usize::MAX, usize::MAX)] {
        assert_eq!(
            compute_los_partition(&grid, [0.0; 3], &radar, index, count, &mut || panic!(
                "invalid partitions should not be traced"
            )),
            Err(LosError::InvalidPartition),
        );
    }
}

#[test]
fn far_radar_hits_the_precision_stall_guard() {
    let cols = 16_384usize;
    let values = vec![0.0; 2 * cols];
    let grid = view(&values, 2, cols as u32);
    let radar = open_radar(1e300);
    let out = run(&grid, [2f64.powi(60), 0.5, 1e6], &radar);
    assert_eq!(out, Err(LosError::RayPrecisionStall));
}

#[test]
fn single_row_and_two_by_two_grids() {
    let values = [1.0, 2.0];
    let out = run(&view(&values, 1, 2), [0.0, 0.0, 5.0], &open_radar(10.0)).unwrap();
    assert_eq!(out.cell_states, vec![UNKNOWN_RAY, UNKNOWN_RAY]);
    let values = [0.0, 1.0, 2.0, 3.0];
    let out = run(&view(&values, 2, 2), [0.5, 0.5, 10.0], &open_radar(10.0)).unwrap();
    assert!(out.cell_states.iter().all(|&s| s == VISIBLE));
    assert!(
        out.quality
            .iter()
            .all(|q| q.is_finite() && *q >= 0.0 && *q <= 1.0)
    );
}

#[test]
fn snap_grid_coordinate_uses_number_epsilon_scaled_tolerance() {
    assert_eq!(
        snap_grid_coordinate(3.0 + 4.0 * f64::EPSILON),
        3.0 + 4.0 * f64::EPSILON
    );
    assert_eq!(snap_grid_coordinate(1.0 + f64::EPSILON), 1.0);
    assert_eq!(snap_grid_coordinate(1.0 - f64::EPSILON / 2.0), 1.0);
    assert!(snap_grid_coordinate(-1e-17).to_bits() == (-0.0f64).to_bits());
    assert!(snap_grid_coordinate(f64::NAN).is_nan());
}

// The ray endpoint is the target node, which lies on the surface: it can never occlude itself.
// Before the exact endpoint, `start_z + 1 * delta_z` (20 + 1 * -27.05 = -7.050000000000001) and
// `grid_start + 1 * delta - col` missed the node by an ulp, and the target became a false SHADOW.

fn counts(states: &[u8]) -> (usize, usize, usize) {
    let n = |s: u8| states.iter().filter(|&&v| v == s).count();
    (n(VISIBLE), n(SHADOW), n(UNKNOWN_RAY))
}

#[test]
fn target_endpoint_rounding_premise() {
    let delta_z: f64 = -7.05 - 20.0;
    assert_eq!(20.0 + 1.0 * delta_z, -7.050000000000001);
}

#[test]
fn target_endpoint_flat_surface_at_minus_7_05_is_visible() {
    let values = vec![-7.05; 9 * 11];
    let grid = view(&values, 9, 11);
    for pos in [[4.0, 4.0, 20.0], [4.3, 3.7, 20.0]] {
        let out = run(&grid, pos, &open_radar(1e6)).unwrap();
        assert_eq!(counts(&out.cell_states), (99, 0, 0), "radar {pos:?}");
    }
}

#[test]
fn target_endpoint_simple_slope_is_visible() {
    let (rows, cols) = (9usize, 11usize);
    let values: Vec<f64> = (0..rows * cols)
        .map(|i| -7.05 + 0.35 * (i % cols) as f64 - 0.15 * (i / cols) as f64)
        .collect();
    let grid = view(&values, rows as u32, cols as u32);
    let out = run(&grid, [4.3, 3.7, 20.0], &open_radar(1e6)).unwrap();
    assert_eq!(counts(&out.cell_states), (99, 0, 0));
}

#[test]
fn target_endpoint_shifted_origin_is_visible() {
    let values = vec![-7.05; 9 * 11];
    let grid = GridView {
        min_x: 1000.1,
        min_y: 2000.3,
        ..view(&values, 9, 11)
    };
    let out = run(&grid, [1000.1 + 4.3, 2000.3 + 3.7, 20.0], &open_radar(1e6)).unwrap();
    assert_eq!(counts(&out.cell_states), (99, 0, 0));
}

#[test]
fn target_endpoint_keeps_real_wall_shadow() {
    let (rows, cols) = (5usize, 9usize);
    let values: Vec<f64> = (0..rows * cols)
        .map(|i| if i % cols == 4 { 30.0 } else { -7.05 })
        .collect();
    let grid = view(&values, rows as u32, cols as u32);
    let out = run(&grid, [0.5, 2.2, 20.0], &open_radar(1e6)).unwrap();
    for r in 0..rows {
        for c in 0..cols {
            if c >= 5 {
                assert_eq!(at(&out, cols, r, c), SHADOW, "{r},{c}");
            }
            if c <= 3 {
                assert_eq!(at(&out, cols, r, c), VISIBLE, "{r},{c}");
            }
        }
    }
}

#[test]
fn target_endpoint_keeps_crest_shadow_at_entry_of_the_incident_triangle() {
    // Quads (row 1, col 1..2) are not renderable, so only the last interval, in triangle 1 of
    // quad (row 1, col 3) = (1,3), (1,4) = target, (2,3), sees the 10 m crest at its entry.
    let (rows, cols) = (4usize, 6usize);
    let mut values = vec![0.0; rows * cols];
    values[2 * cols + 2] = f64::NAN;
    values[cols + 3] = 10.0;
    values[2 * cols + 3] = 10.0;
    let grid = view(&values, rows as u32, cols as u32);
    let out = run(&grid, [0.5, 1.4, 5.0], &open_radar(1e6)).unwrap();
    assert_eq!(at(&out, cols, 1, 4), SHADOW);
    assert_eq!(at(&out, cols, 1, 3), UNKNOWN_RAY);
}

#[test]
fn incident_triangles_match_an_exhaustive_mesh_scan() {
    // Enumerate every quad instead of deriving the candidate range. Exercise
    // both sides of the diagonal snap boundary, vertices, lines and holes.
    let (rows, cols) = (4, 5);
    let points = [
        -f64::EPSILON,
        -0.0,
        0.0,
        0.25,
        0.5 - 2.0 * f64::EPSILON,
        0.5 - f64::EPSILON,
        0.5,
        0.5 + f64::EPSILON,
        0.5 + 2.0 * f64::EPSILON,
        0.75,
        1.0_f64.next_down(),
        1.0,
        1.0_f64.next_up(),
        1.875,
        2.0,
        2.125,
        3.0,
        4.0,
        4.0_f64.next_up(),
        f64::INFINITY,
        f64::NAN,
    ];
    for hole in 0..=rows * cols {
        let mut values: Vec<_> = (0..rows * cols).map(|i| i as f64).collect();
        if let Some(v) = values.get_mut(hole) {
            *v = f64::NAN;
        }
        let dem = Dem {
            values: &values,
            rows,
            cols,
        };
        for x in points {
            for y in points {
                let mut expected = Vec::new();
                for row in 0..rows - 1 {
                    for col in 0..cols - 1 {
                        if !(x >= col as f64
                            && x <= (col + 1) as f64
                            && y >= row as f64
                            && y <= (row + 1) as f64)
                        {
                            continue;
                        }
                        let corners = [
                            dem.at(row, col),
                            dem.at(row, col + 1),
                            dem.at(row + 1, col),
                            dem.at(row + 1, col + 1),
                        ];
                        if corners.iter().all(|z| z.is_finite()) {
                            let d = snap_grid_coordinate((x - col as f64) + (y - row as f64));
                            if d <= 1.0 {
                                expected.push((row, col, corners, false));
                            }
                            if d >= 1.0 {
                                expected.push((row, col, corners, true));
                            }
                        }
                    }
                }
                let mut actual = Vec::new();
                let found =
                    for_each_incident_triangle(dem, x, y, |r, c, tl, tr, bl, br, second| {
                        actual.push((r, c, [tl, tr, bl, br], second));
                    });
                assert_eq!(actual, expected, "({x}, {y}), hole {hole}");
                assert_eq!(found, !expected.is_empty());
            }
        }
    }
}

#[test]
fn crossing_reuse_matches_fresh_division_at_and_around_intersections() {
    for origin in [-4.875, -0.1, 0.0, 1.0, 2.25, 3.1, 8.0, 19.625] {
        for target in 0..16 {
            let delta = f64::from(target) - origin;
            let mut pending = Crossing::default();
            for i in 0..=256 {
                let t = f64::from(i) / 256.0;
                for t in [t.next_down().max(0.0), t, t.next_up()] {
                    let coordinate = origin + t * delta;
                    let fresh = next_crossing_parameter(
                        coordinate,
                        origin,
                        delta,
                        t,
                        &mut Crossing::default(),
                    );
                    let reused =
                        next_crossing_parameter(coordinate, origin, delta, t, &mut pending);
                    assert_eq!(fresh.map(f64::to_bits), reused.map(f64::to_bits));
                }
            }
        }
    }
}

#[test]
fn rays_match_independent_samples_and_all_exact_mesh_crossings() {
    // A finite, asymmetric DEM. The direct interpolator selects triangles from
    // barycentric coordinates and never uses the production visitor or tracer.
    let (rows, cols) = (7, 9);
    let values: Vec<_> = (0..rows * cols)
        .map(|i| ((i * 37 + i * i * 3) % 67) as f64 / 8.0)
        .collect();
    let grid = view(&values, rows as u32, cols as u32);
    let height = |x: f64, y: f64| {
        let col = (x.floor() as usize).min(cols - 2);
        let row = (y.floor() as usize).min(rows - 2);
        let offset = row * cols + col;
        let u = x - col as f64;
        let v = y - row as f64;
        if u + v <= 1.0 {
            values[offset] * (1.0 - u - v) + values[offset + 1] * u + values[offset + cols] * v
        } else {
            values[offset + 1] * (1.0 - v)
                + values[offset + cols] * (1.0 - u)
                + values[offset + cols + 1] * (u + v - 1.0)
        }
    };
    for start in [[3.25, 1.625, 11.3], [0.0, 6.0, 9.1], [4.0, 3.0, 9.1]] {
        let result = run(&grid, start, &open_radar(1e4)).unwrap();
        let [x, y, z] = start;
        for (index, &target_z) in values.iter().enumerate() {
            let dx = (index % cols) as f64 - x;
            let dy = (index / cols) as f64 - y;
            // Exclude only t=1, the target node where terrain and ray coincide.
            let above_ray = |t: f64| height(x + t * dx, y + t * dy) > z + t * (target_z - z);
            let dense = (0..1024).any(|i| above_ray(f64::from(i) / 1024.0));
            let crossing =
                [(x, dx), (y, dy), (x + y, dx + dy)]
                    .into_iter()
                    .any(|(origin, delta)| {
                        delta != 0.0
                            && (0..rows + cols).any(|line| {
                                let t = (line as f64 - origin) / delta;
                                (0.0..1.0).contains(&t) && above_ray(t)
                            })
                    });
            let expected = if dense || crossing { SHADOW } else { VISIBLE };
            assert_eq!(
                result.cell_states[index], expected,
                "start={start:?}, index={index}"
            );
        }
    }
}

#[test]
fn selected_targets_match_full_grid_with_external_occluders_and_holes() {
    let radar = open_radar(100.0);
    let (rows, cols) = (5, 10);
    let mut values: Vec<_> = (0..rows * cols)
        .map(|i| ((i * 7) % 11) as f64 * 0.01)
        .collect();
    for r in 0..rows {
        values[r * cols + 5] = 25.0;
    }
    values[cols + 2] = f64::NAN;
    let grid = view(&values, rows as u32, cols as u32);
    let position = [0.0, 1.0, 3.0];
    let full = run(&grid, position, &radar).unwrap();
    assert_eq!(full.cell_states[12], NODATA);
    assert_eq!(full.cell_states[14], UNKNOWN_RAY);
    assert_eq!(full.cell_states[19], SHADOW);
    let all: Vec<u32> = (0..values.len() as u32).collect();
    for indices in [&[][..], &[0, 11, 12, 14, 19, 40, 49], &all] {
        let mut polls = 0;
        let subset = compute_plan_targets(&grid, position, &radar, indices, &mut || {
            polls += 1;
            false
        })
        .unwrap();
        assert_eq!(polls, rows);
        assert_eq!(subset.cell_states.len(), indices.len());
        assert_eq!(subset.quality.len(), indices.len());
        assert_eq!(subset.projection.len(), indices.len());
        for (i, &original) in indices.iter().enumerate() {
            let j = original as usize;
            assert_eq!(subset.cell_states[i], full.cell_states[j]);
            assert_eq!(subset.quality[i].to_bits(), full.quality[j].to_bits());
            assert_eq!(subset.projection[i].to_bits(), full.projection[j].to_bits());
        }
    }
}

#[test]
fn target_selection_rejects_invalid_indices_and_polls_inside_long_rays() {
    let grid = view(&[0.0; 4096], 2, 2048);
    let radar = open_radar(5000.0);
    let position = [0.0, 0.0, 10.0];
    for indices in [&[3, 3][..], &[8, 6], &[4096], &[u32::MAX], &[0; 4097]] {
        let result = compute_plan_targets(&grid, position, &radar, indices, &mut || {
            panic!("invalid targets")
        });
        assert_eq!(result, Err(LosError::InvalidTargets));
    }
    assert_eq!(LosError::InvalidTargets.code(), "LOS_INVALID_TARGETS");
    let mut polls = 0;
    let result = compute_plan_targets(&grid, position, &radar, &[2047], &mut || {
        polls += 1;
        polls == 2
    });
    assert_eq!(result, Err(LosError::DeadlineExceeded));
    assert_eq!(polls, 2);
}
