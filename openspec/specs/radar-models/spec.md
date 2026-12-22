# Radar Models Specification

## Purpose

Data-driven radar parameter management for the supported slope monitoring radar models.

## Requirements

### Requirement: Radar Model Registry

The system MUST define each radar model as a data configuration with parameters: maximum range, horizontal angular coverage, vertical angular coverage, and beam resolution.

#### Scenario: List available models

- GIVEN the application is initialized
- WHEN the radar model selector renders
- THEN the user sees GroundProbe SSR-FX, IBIS-ArcSAR360, Reutech MSR, and CHCNAV PS-2000 as selectable options

#### Scenario: Select a radar model

- GIVEN the model selector is displayed
- WHEN the user selects a radar model
- THEN the system loads that model's parameters and triggers coverage recomputation

### Requirement: GroundProbe SSR-FX Parameters

The system SHALL include GroundProbe SSR-FX with its operational range, angular coverage, and resolution parameters.

#### Scenario: GroundProbe coverage computation

- GIVEN GroundProbe SSR-FX is the selected model
- WHEN coverage analysis runs
- THEN the system applies the SSR-FX range and sector parameters to ray-casting

### Requirement: IBIS-ArcSAR360 Parameters

The system SHALL include IBIS-ArcSAR360 with its 360° scanning parameters.

#### Scenario: IBIS 360° coverage computation

- GIVEN IBIS-ArcSAR360 is the selected model
- WHEN coverage analysis runs
- THEN the system applies full 360° horizontal coverage parameters to ray-casting

### Requirement: Reutech MSR Parameters

The system SHALL include Reutech MSR with its operational parameters.

#### Scenario: Reutech coverage computation

- GIVEN Reutech MSR is the selected model
- WHEN coverage analysis runs
- THEN the system applies the MSR range and sector parameters to ray-casting

### Requirement: CHCNAV PS-2000 Parameters

The system SHALL include CHCNAV PS-2000 with its 5000 m maximum range, ±30° vertical adjustment and 360° scanning parameters.

#### Scenario: CHCNAV PS-2000 360° coverage computation

- GIVEN CHCNAV PS-2000 is the selected model
- WHEN coverage analysis runs
- THEN the system applies its 5000 m range and full 360° horizontal coverage to ray-casting

### Requirement: Radar Scan Time

The system SHALL freeze the effective scan time and factory sweep with each analysis and estimate wall scan time from visible nodes. The configured time is an application default or user input, not a manufacturer claim; PS-2000 alone matches its datasheet (360° in 120 s).

#### Scenario: Default scan time per model

- GIVEN a bundled profile without an override
- WHEN an analysis starts
- THEN GroundProbe SSR-FX, IBIS-ArcSAR360 and Reutech MSR use 4 minutes and CHCNAV PS-2000 uses 2 minutes for the factory sweep

#### Scenario: Wall scan time

- GIVEN visible nodes and a valid area to monitor, when present
- WHEN the wall time is calculated
- THEN the time is proportional to the smallest azimuth arc containing the visible nodes inside that area, without elevation, or all visible nodes if the area contains no valid nodes
- AND parallel radars take the time of the slowest radar
- AND a wall arc wider than the factory sweep can take longer than the configured time

### Requirement: Radar Band

The system SHALL carry a frequency band per radar profile for the interference risk comparison and SHALL freeze it with
each analysis. The bundled profiles GroundProbe SSR-FX and Reutech MSR use band X, and IBIS-ArcSAR360 and CHCNAV PS-2000
use band Ku; these bands come from publications and datasheets and are not validated specifications. Custom profiles
accept an optional band; a profile saved before the field existed stays without one, and because profiles cannot be
edited, giving one a band means creating it again. A missing band MUST produce a «Sin datos» pair, never a level.

#### Scenario: Bundled profile bands

- GIVEN the four bundled profiles
- WHEN an analysis starts
- THEN the analysis freezes band X for GroundProbe SSR-FX and Reutech MSR and band Ku for IBIS-ArcSAR360 and CHCNAV PS-2000

#### Scenario: Custom profile without band

- GIVEN a custom profile saved without a band, or saved before the field existed
- WHEN the radar is compared against another radar
- THEN the pair is labelled «Sin datos» with the reason that the band is not specified

### Requirement: Model Parameter Extensibility

The system SHOULD allow adding new radar models via configuration without code changes.

#### Scenario: Add a new model via config

- GIVEN a JSON config file with a new radar model's parameters
- WHEN the application reloads
- THEN the new model appears in the selector with correct parameters
