export class CreateEndpointDto {
  url!: string;
}

export class UpdateEndpointDto {
  url?: string;
  enabled?: boolean;
}
